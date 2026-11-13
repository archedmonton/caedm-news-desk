import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteUser } from "@/lib/auth/users";
import { MAX_AVATAR_UPLOAD_BYTES, processAvatar, readAvatar, removeOwnAvatar, setOwnAvatar } from "@/lib/avatars";
import { first } from "@/lib/db/client";
import { auditLogs, userAvatars, users } from "@/lib/db/schema";
import { testDb } from "./helpers";

type DB = Awaited<ReturnType<typeof testDb>>;

const photo = (width = 640, height = 480, format: "jpeg" | "png" | "webp" = "jpeg") =>
  sharp({ create: { width, height, channels: 3, background: { r: 134, g: 0, b: 56 } } })
    .withExif({ IFD0: { Make: "PhoneCo", Model: "Camera 12" } })
    [format]()
    .toBuffer();

async function addUser(db: DB, email: string) {
  return (await db.insert(users).values({ email, name: email.split("@")[0], status: "active" }).returning())[0];
}

describe("profile pictures", () => {
  let db: DB;
  beforeEach(async () => {
    db = await testDb();
  });

  it("are re-encoded to a small square WebP without camera metadata", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const out = await processAvatar(await photo(640, 480, format));
      const meta = await sharp(out).metadata();
      expect(meta).toMatchObject({ format: "webp", width: 256, height: 256 });
      expect(meta.exif).toBeUndefined();
      expect(out.length).toBeLessThan(20_000);
    }
  });

  it("reject files that aren't JPEG, PNG or WebP, whatever they are called", async () => {
    await expect(processAvatar(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"))).rejects.toThrow(
      "Please choose a JPEG, PNG or WebP picture.",
    );
    const gif = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#fff" } }).gif().toBuffer();
    await expect(processAvatar(gif)).rejects.toThrow("Please choose a JPEG, PNG or WebP picture.");
    // A JPEG header followed by garbage.
    await expect(processAvatar(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]))).rejects.toThrow(/couldn't be read/);
  });

  it("reject pictures that are too small or too large", async () => {
    await expect(processAvatar(await photo(40, 40))).rejects.toThrow(/too small/);
    await expect(processAvatar(Buffer.alloc(MAX_AVATAR_UPLOAD_BYTES + 1, 0xff))).rejects.toThrow(/too large/);
  });

  it("can be added, replaced and removed, and old links stop working", async () => {
    const me = await addUser(db, "me@caedm.ca");
    const v1 = await setOwnAvatar(me.id, await photo(), db);
    expect((await first(db.select().from(users).where(eq(users.id, me.id))))!.avatarVersion).toBe(v1);
    expect((await readAvatar(me.id, v1, db))!.contentType).toBe("image/webp");

    const v2 = await setOwnAvatar(me.id, await photo(300, 300, "png"), db);
    expect(v2).not.toBe(v1);
    expect(await readAvatar(me.id, v1, db)).toBeNull();
    expect(await readAvatar(me.id, v2, db)).not.toBeNull();
    expect(await db.select().from(userAvatars)).toHaveLength(1);

    await removeOwnAvatar(me.id, db);
    expect((await first(db.select().from(users).where(eq(users.id, me.id))))!.avatarVersion).toBeNull();
    expect(await readAvatar(me.id, v2, db)).toBeNull();
    expect(await db.select().from(userAvatars)).toHaveLength(0);
    const actions = (await db.select().from(auditLogs).where(eq(auditLogs.userId, me.id))).map((a) => a.action);
    expect(actions).toEqual(["account.avatar_updated", "account.avatar_updated", "account.avatar_removed"]);
  });

  it("belong to one person: setting yours never changes a colleague's", async () => {
    const me = await addUser(db, "me@caedm.ca");
    const colleague = await addUser(db, "colleague@caedm.ca");
    const theirs = await setOwnAvatar(colleague.id, await photo(), db);
    await setOwnAvatar(me.id, await photo(), db);
    await removeOwnAvatar(me.id, db);
    expect(await readAvatar(colleague.id, theirs, db)).not.toBeNull();
    // A guessed or stale version for someone else's id gets nothing.
    expect(await readAvatar(colleague.id, "not-the-version", db)).toBeNull();
  });

  it("are deleted with the account", async () => {
    const admin = await addUser(db, "admin@caedm.ca");
    const gone = await addUser(db, "leaving@caedm.ca");
    await setOwnAvatar(gone.id, await photo(), db);
    await deleteUser(gone.id, admin.id, db);
    expect(await db.select().from(userAvatars)).toHaveLength(0);
  });

  it("can only be changed for the signed-in account: the actions take no user id", () => {
    const src = readFileSync("src/actions/account.ts", "utf8");
    expect(src).toMatch(/setOwnAvatar\(user\.id,/);
    expect(src).toMatch(/removeOwnAvatar\(user\.id\)/);
    expect(src).not.toMatch(/fd\.get\("(userId|id|user)"\)/);
  });
});
