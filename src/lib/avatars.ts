import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import sharp, { type Metadata } from "sharp";
import { audit } from "./audit";
import { first, getDb, type DB } from "./db/client";
import { userAvatars, users } from "./db/schema";
import { env, isProduction } from "./env";
import { storageClient, type StorageClient } from "./supabase-storage";

/** Stored size: square, shown at up to 96 px on high-density screens. */
export const AVATAR_SIZE = 256;
/** The browser crops and shrinks the photo before uploading, so a real upload is far smaller than this. */
export const MAX_AVATAR_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40_000_000;
const MIN_SIDE = 64;

type Stored = { data: Buffer; contentType: string };

/**
 * Where profile pictures live, chosen by AVATAR_STORAGE. "database" keeps one small re-encoded WebP per person in
 * `user_avatars` and needs no extra service; "supabase" keeps them in a private Storage bucket.
 */
export interface AvatarStore {
  put(userId: number, version: string, image: Stored): Promise<void>;
  get(userId: number, version: string): Promise<Stored | null>;
  remove(userId: number): Promise<void>;
}

export function databaseAvatarStore(db: DB): AvatarStore {
  return {
    async put(userId, version, { data, contentType }) {
      const row = { userId, version, contentType, data, bytes: data.length, updatedAt: Date.now() };
      await db.insert(userAvatars).values(row).onConflictDoUpdate({ target: userAvatars.userId, set: row });
    },
    async get(userId, version) {
      const row = await first(
        db
          .select({ data: userAvatars.data, contentType: userAvatars.contentType })
          .from(userAvatars)
          .where(and(eq(userAvatars.userId, userId), eq(userAvatars.version, version))),
      );
      return row ?? null;
    },
    async remove(userId) {
      await db.delete(userAvatars).where(eq(userAvatars.userId, userId));
    },
  };
}

/**
 * One object per person, overwritten on replace. Which version is current is decided by `users.avatar_version`
 * (see readAvatar), so the path doesn't need it. Pictures saved before the switch to Storage are still read from
 * the database until the person uploads a new one.
 */
export function supabaseAvatarStore(storage: StorageClient, db: DB): AvatarStore {
  const fallback = databaseAvatarStore(db);
  const path = (userId: number) => `users/${userId}.webp`;
  return {
    async put(userId, _version, { data, contentType }) {
      await storage.upload(path(userId), data, contentType);
      await fallback.remove(userId);
    },
    async get(userId, version) {
      return (await storage.download(path(userId))) ?? (await fallback.get(userId, version));
    },
    async remove(userId) {
      await storage.remove(path(userId));
      await fallback.remove(userId);
    },
  };
}

export function avatarStore(db: DB = getDb()): AvatarStore {
  const e = env();
  if (e.AVATAR_STORAGE === "database") return databaseAvatarStore(db);
  if (!e.SUPABASE_URL || !e.SUPABASE_SECRET_KEY) {
    throw new Error("Profile pictures are set to use Supabase Storage, but SUPABASE_URL or SUPABASE_SECRET_KEY is missing.");
  }
  if (isProduction() && !e.SUPABASE_URL.startsWith("https://")) throw new Error("SUPABASE_URL must start with https://.");
  return supabaseAvatarStore(storageClient({ url: e.SUPABASE_URL, key: e.SUPABASE_SECRET_KEY, bucket: e.SUPABASE_AVATAR_BUCKET }), db);
}

/** File type from its first bytes; the browser's claimed type and the file name are not trusted. */
export function sniffImageType(buf: Uint8Array): "jpeg" | "png" | "webp" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => buf[i] === b)) return "png";
  if (buf.length >= 12 && String.fromCharCode(...buf.subarray(0, 4)) === "RIFF" && String.fromCharCode(...buf.subarray(8, 12)) === "WEBP")
    return "webp";
  return null;
}

/**
 * Decodes and re-encodes the picture: only real JPEG, PNG and WebP images get through, orientation is applied, and
 * all metadata (camera details, GPS location) is dropped.
 */
export async function processAvatar(input: Buffer): Promise<Buffer> {
  if (input.length > MAX_AVATAR_UPLOAD_BYTES) throw new Error("That picture is too large. Please choose one under 2 MB.");
  const kind = sniffImageType(input);
  if (!kind) throw new Error("Please choose a JPEG, PNG or WebP picture.");
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new Error("That picture couldn't be read. Please choose another JPEG, PNG or WebP picture.");
  }
  if (meta.format !== kind) throw new Error("Please choose a JPEG, PNG or WebP picture.");
  if ((meta.width ?? 0) < MIN_SIDE || (meta.height ?? 0) < MIN_SIDE) throw new Error(`That picture is too small. Please use one at least ${MIN_SIDE} pixels wide.`);
  try {
    return await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover" })
      .flatten({ background: "#ffffff" })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new Error("That picture couldn't be read. Please choose another JPEG, PNG or WebP picture.");
  }
}

/** Sets the signed-in person's own picture. There is deliberately no way to pass someone else's id from a form. */
export async function setOwnAvatar(userId: number, file: Buffer, db: DB = getDb(), store = avatarStore(db)) {
  const data = await processAvatar(file);
  const version = randomBytes(9).toString("base64url");
  await store.put(userId, version, { data, contentType: "image/webp" });
  await db.update(users).set({ avatarVersion: version, updatedAt: Date.now() }).where(eq(users.id, userId));
  await audit("account.avatar_updated", "user", userId, userId, { bytes: data.length }, db);
  return version;
}

export async function removeOwnAvatar(userId: number, db: DB = getDb(), store = avatarStore(db)) {
  await db.update(users).set({ avatarVersion: null, updatedAt: Date.now() }).where(eq(users.id, userId));
  await store.remove(userId);
  await audit("account.avatar_removed", "user", userId, userId, undefined, db);
}

/** The current picture, if `version` is still current (older URLs stop working once a picture is replaced). */
export async function readAvatar(userId: number, version: string, db: DB = getDb(), store = avatarStore(db)) {
  const u = await first(db.select({ avatarVersion: users.avatarVersion }).from(users).where(eq(users.id, userId)));
  if (!u?.avatarVersion || u.avatarVersion !== version) return null;
  return await store.get(userId, version);
}
