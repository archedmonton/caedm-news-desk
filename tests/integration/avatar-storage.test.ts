import http from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { avatarStore, databaseAvatarStore, readAvatar, removeOwnAvatar, setOwnAvatar, supabaseAvatarStore } from "@/lib/avatars";
import { userAvatars, users } from "@/lib/db/schema";
import { resetEnvCache } from "@/lib/env";
import { StorageError, storageClient } from "@/lib/supabase-storage";
import { testDb } from "./helpers";

type DB = Awaited<ReturnType<typeof testDb>>;
type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders };

const SECRET = "sb_secret_test_only_not_a_real_key";

/** A stand-in for Supabase Storage: one private bucket "avatars", answering like the real API. */
function fakeStorage() {
  const objects = new Map<string, { data: Buffer; type: string }>();
  const seen: Seen[] = [];
  let mode: "ok" | "forbidden" | "slow" = "ok";
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers });
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const json = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
      if (mode === "slow") return; // never answers
      if (req.headers.apikey !== SECRET || mode === "forbidden") return json(403, { statusCode: "403", error: "Unauthorized", message: "Invalid key" });
      const url = req.url!;
      let m: RegExpMatchArray | null;
      if (req.method === "GET" && url === "/storage/v1/bucket/avatars")
        return json(200, { id: "avatars", public: false, file_size_limit: 1048576, allowed_mime_types: ["image/webp"] });
      if (req.method === "POST" && url === "/storage/v1/object/list/avatars") return json(200, [...objects.keys()].slice(0, 1).map((name) => ({ name })));
      if (req.method === "POST" && (m = url.match(/^\/storage\/v1\/object\/avatars\/(.+)$/))) {
        objects.set(m[1], { data: Buffer.concat(chunks), type: String(req.headers["content-type"]) });
        return json(200, { Key: `avatars/${m[1]}` });
      }
      if (req.method === "GET" && (m = url.match(/^\/storage\/v1\/object\/authenticated\/avatars\/(.+)$/))) {
        const o = objects.get(m[1]);
        if (!o) return json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
        return res.writeHead(200, { "Content-Type": o.type, "Content-Length": o.data.length }).end(o.data);
      }
      if (req.method === "DELETE" && (m = url.match(/^\/storage\/v1\/object\/avatars\/(.+)$/))) {
        if (!objects.delete(m[1])) return json(400, { statusCode: "404", error: "not_found", message: "Object not found" });
        return json(200, { message: "Successfully deleted" });
      }
      json(400, { statusCode: "404", error: "not_found", message: "Bucket not found" });
    });
  });
  return {
    objects,
    seen,
    setMode: (m: typeof mode) => (mode = m),
    start: () => new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))),
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const photo = () => sharp({ create: { width: 400, height: 300, channels: 3, background: "#005493" } }).jpeg().toBuffer();

describe("profile pictures in Supabase Storage", () => {
  const fake = fakeStorage();
  let url = "";
  let db: DB;
  const client = (key = SECRET, bucket = "avatars") => storageClient({ url, key, bucket, timeoutMs: 1500 });

  beforeAll(async () => {
    url = await fake.start();
  });
  afterAll(() => fake.stop());
  beforeEach(async () => {
    db = await testDb();
    fake.objects.clear();
    fake.seen.length = 0;
    fake.setMode("ok");
  });

  async function addUser(email: string) {
    return (await db.insert(users).values({ email, name: email.split("@")[0], status: "active" }).returning())[0];
  }

  it("are stored in the bucket, not the database, and old links stop working when replaced", async () => {
    const store = supabaseAvatarStore(client(), db);
    const me = await addUser("me@caedm.ca");
    const v1 = await setOwnAvatar(me.id, await photo(), db, store);
    expect([...fake.objects.keys()]).toEqual([`users/${me.id}.webp`]);
    expect(fake.objects.get(`users/${me.id}.webp`)!.type).toBe("image/webp");
    expect(await db.select().from(userAvatars)).toHaveLength(0);
    const img = await readAvatar(me.id, v1, db, store);
    expect((await sharp(img!.data).metadata()).format).toBe("webp");

    const v2 = await setOwnAvatar(me.id, await photo(), db, store);
    expect(fake.objects.size).toBe(1);
    expect(await readAvatar(me.id, v1, db, store)).toBeNull();
    expect(await readAvatar(me.id, v2, db, store)).not.toBeNull();

    await removeOwnAvatar(me.id, db, store);
    expect(fake.objects.size).toBe(0);
    expect(await readAvatar(me.id, v2, db, store)).toBeNull();
  });

  it("keep showing pictures saved in the database before the switch", async () => {
    const me = await addUser("me@caedm.ca");
    const old = await setOwnAvatar(me.id, await photo(), db, databaseAvatarStore(db));
    const store = supabaseAvatarStore(client(), db);
    expect(await readAvatar(me.id, old, db, store)).not.toBeNull();
    // The next upload moves it to the bucket and drops the database copy.
    await setOwnAvatar(me.id, await photo(), db, store);
    expect(await db.select().from(userAvatars)).toHaveLength(0);
    expect(fake.objects.size).toBe(1);
  });

  it("send a new-style secret key only as apikey, and a legacy service_role key as a bearer token too", async () => {
    await client().bucketInfo();
    expect(fake.seen[0].headers.apikey).toBe(SECRET);
    expect(fake.seen[0].headers.authorization).toBeUndefined();

    const legacy = "eyJhbGciOiJIUzI1NiJ9.e30.sig";
    await client(legacy).bucketInfo().catch(() => {});
    expect(fake.seen[1].headers.authorization).toBe(`Bearer ${legacy}`);
  });

  it("report storage failures without leaking the key, and give up instead of hanging", async () => {
    fake.setMode("forbidden");
    const err = await client().upload("users/1.webp", Buffer.from("x"), "image/webp").catch((e) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect(err.status).toBe(403);
    expect(err.message).toContain("Invalid key");
    expect(err.message).not.toContain(SECRET);

    fake.setMode("slow");
    await expect(client().download("users/1.webp")).rejects.toThrow("Supabase Storage timed out.");
  });

  it("treat a missing object as no picture, and removing a missing one as done", async () => {
    expect(await client().download("users/99.webp")).toBeNull();
    await expect(client().remove("users/99.webp")).resolves.toBeUndefined();
    expect(await client("sb_secret_x", "missing").bucketInfo().catch((e) => e.status)).toBe(403);
    expect(await client(SECRET, "missing").bucketInfo()).toBeNull();
  });

  describe("choosing the store", () => {
    const saved = { ...process.env };
    afterEach(() => {
      process.env = { ...saved };
      resetEnvCache();
    });

    it("uses the database unless AVATAR_STORAGE=supabase, and refuses half a Supabase setup", () => {
      delete process.env.AVATAR_STORAGE;
      resetEnvCache();
      expect(() => avatarStore(db)).not.toThrow();

      process.env.AVATAR_STORAGE = "supabase";
      delete process.env.SUPABASE_SECRET_KEY;
      process.env.SUPABASE_URL = "https://example.supabase.co";
      resetEnvCache();
      expect(() => avatarStore(db)).toThrow(/SUPABASE_SECRET_KEY is missing/);
    });
  });
});
