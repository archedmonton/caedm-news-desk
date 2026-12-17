import { describeError } from "./_bootstrap";
import { sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { closeDb, getDb, openPostgres } from "../src/lib/db/client";
import { env } from "../src/lib/env";
import { storageClient } from "../src/lib/supabase-storage";

// Read-only reachability check for production settings: one SELECT per database URL, an SMTP login and, when
// profile pictures use Supabase Storage, the bucket's settings. Never sends email or changes anything. Run from a network outside the CAEDM firewall to see what Vercel will see.
async function check(label: string, fn: () => Promise<string | void>) {
  try {
    const note = await fn();
    console.log(`✓ ${label}${note ? `: ${note}` : ""}`);
    return true;
  } catch (err) {
    console.error(`✗ ${label}: ${describeError(err)}`);
    return false;
  }
}

async function main() {
  const e = env();
  const results: boolean[] = [];

  results.push(
    await check("Database (DATABASE_URL, transaction pooler)", async () => {
      if (!e.DATABASE_URL) throw new Error("DATABASE_URL is not set");
      const rows = (await getDb().execute(sql`select count(*)::int as n from information_schema.tables where table_name = 'users'`)) as unknown as {
        n: number;
      }[];
      return rows[0]?.n ? "connected, tables exist" : "connected, but tables are missing: run npm run db:setup:prod";
    }),
  );

  if (e.DATABASE_URL_DIRECT) {
    results.push(
      await check("Database (DATABASE_URL_DIRECT, session pooler)", async () => {
        const h = openPostgres(e.DATABASE_URL_DIRECT!, { max: 1 });
        try {
          await h.db.execute(sql`select 1`);
        } finally {
          await h.close();
        }
      }),
    );
  }

  if (e.EMAIL_TRANSPORT === "smtp") {
    results.push(
      await check(`SMTP login (${e.SMTP_HOST}:${e.SMTP_PORT ?? 587})`, async () => {
        const t = nodemailer.createTransport({
          host: e.SMTP_HOST,
          port: e.SMTP_PORT ?? 587,
          secure: e.SMTP_SECURE,
          auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASSWORD } : undefined,
          connectionTimeout: 15_000,
          greetingTimeout: 15_000,
        });
        await t.verify();
        t.close();
        return "reachable and accepted the login (no email sent)";
      }),
    );
  }

  console.log(`· Announcements are sent from ${e.ANNOUNCEMENT_FROM}${e.EMAIL_TRANSPORT === "graph" ? " (ignored with Graph: mail comes from GRAPH_SENDER)" : ""}`);
  if (!e.PROFILE_PHOTOS_ENABLED) {
    console.log("· Profile photos: switched off (PROFILE_PHOTOS_ENABLED is not \"true\")");
  } else if (e.AVATAR_STORAGE === "supabase") {
    results.push(
      await check(`Supabase Storage (bucket "${e.SUPABASE_AVATAR_BUCKET}")`, async () => {
        if (!e.SUPABASE_URL || !e.SUPABASE_SECRET_KEY) throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must both be set");
        if (!e.SUPABASE_URL.startsWith("https://")) throw new Error("SUPABASE_URL must start with https://");
        const storage = storageClient({ url: e.SUPABASE_URL, key: e.SUPABASE_SECRET_KEY, bucket: e.SUPABASE_AVATAR_BUCKET });
        const b = await storage.bucketInfo();
        if (!b) throw new Error("the bucket doesn't exist: create it (see docs/DEPLOYMENT.md)");
        if (b.public) throw new Error("the bucket is public: turn off \"Public bucket\" so only signed-in staff can see pictures");
        await storage.canList();
        const notes = [
          b.file_size_limit ? null : "tip: set a file size limit of 1 MB",
          b.allowed_mime_types?.length ? null : "tip: allow only image/webp",
        ].filter(Boolean);
        return `private, key accepted${notes.length ? `; ${notes.join("; ")}` : ""}`;
      }),
    );
  } else {
    console.log("· Profile pictures: stored in the database (AVATAR_STORAGE is not \"supabase\")");
  }

  if (results.includes(false)) process.exitCode = 1;
}

main().finally(closeDb);
