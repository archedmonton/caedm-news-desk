import { hashPassword } from "../../src/lib/auth/password";
import { closeDb, getDb } from "../../src/lib/db/client";
import { and, eq, inArray } from "drizzle-orm";
import { invitations, sources, users } from "../../src/lib/db/schema";
import { setState } from "../../src/lib/settings";
import { sha256 } from "../../src/lib/ingest/url";

// Fictional invitations for the isolated e2e database only, so the expired and already-used link pages can be
// tested and captured. These tokens are meaningless anywhere else.
export const E2E_TOKENS = { expired: "e2e-expired-invitation-token-0001", used: "e2e-used-invitation-token-0002" };
/** An ordinary signed-up account for the password reset journey. */
export const E2E_RESET_USER = { email: "reset.person@caedm.ca", password: "e2e original password" };
/** For the profile tests, so renaming it can't affect the development sign-in accounts. */
export const E2E_PROFILE_USER = { email: "profile.person@caedm.ca", password: "e2e profile password" };
/** Receives announcements and developer access in tests/e2e/developer.spec.ts. */
export const E2E_SUCCESSOR = { email: "successor.person@caedm.ca", name: "Riley Successor" };

async function main() {
  if (!(process.env.PGLITE_DIR ?? "").includes("e2e")) throw new Error("Refusing to seed fixtures outside the e2e database.");
  const db = getDb();
  const now = Date.now();
  await db.insert(users).values([
    { email: "expired.invite@caedm.ca", name: "Sam Example", role: "member", status: "invited" },
    { email: "used.invite@caedm.ca", name: "Alex Example", role: "member", status: "active" },
    { email: E2E_RESET_USER.email, name: "Jordan Example", role: "member", status: "active", passwordHash: await hashPassword(E2E_RESET_USER.password) },
    {
      email: E2E_PROFILE_USER.email,
      name: "Casey Example",
      role: "member",
      status: "active",
      passwordHash: await hashPassword(E2E_PROFILE_USER.password),
      lastLoginAt: now - 86400_000,
    },
    { email: E2E_SUCCESSOR.email, name: E2E_SUCCESSOR.name, role: "member", status: "active", lastLoginAt: now - 3600_000 },
  ]);
  await db.insert(invitations).values([
    { email: "expired.invite@caedm.ca", role: "member", tokenHash: sha256(E2E_TOKENS.expired), expiresAt: now - 3600_000, createdAt: now - 80 * 3600_000 },
    { email: "used.invite@caedm.ca", role: "member", tokenHash: sha256(E2E_TOKENS.used), expiresAt: now + 3600_000, acceptedAt: now - 60_000, createdAt: now - 3600_000 },
  ]);
  // As if this morning's refresh had read every monitored source (checks are deferred, so nothing real is fetched).
  await db
    .update(sources)
    .set({ lastCheckedAt: now - 20 * 60_000, lastSuccessAt: now - 20 * 60_000 })
    .where(and(eq(sources.verified, true), eq(sources.enabled, true), inArray(sources.method, ["rss", "html"])));
  // The first background refresh runs as soon as someone signs in. The administrator already receiving alerts makes
  // its outcome predictable: a simulated alert to them, rather than "nobody has alerts turned on".
  await db.update(users).set({ notifyAlerts: "all" }).where(eq(users.email, "dev.admin@caedm.ca"));
  await setState("tick", { lastTickAt: now - 20 * 60_000, trigger: "cron", durationMs: 4200, checked: 4, newStories: 0, briefs: 0 }, db);
  await closeDb();
  console.log("✓ e2e invitation, password reset and profile fixtures");
}

void main();
