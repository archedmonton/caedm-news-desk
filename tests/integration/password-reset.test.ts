import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import {
  completePasswordReset,
  inspectPasswordReset,
  MAX_RESETS_PER_HOUR,
  RESET_REQUESTED,
  RESET_TTL_MS,
  requestPasswordReset,
  sendPasswordResetByAdmin,
} from "@/lib/auth/password-reset";
import { authenticate, deleteUser } from "@/lib/auth/users";
import { first } from "@/lib/db/client";
import { resetEnvCache } from "@/lib/env";
import { setTransportOverride } from "@/lib/notify/transport";
import { canViewNotification } from "@/lib/notify/visibility";
import { auditLogs, notifications, passwordResets, sessions, users } from "@/lib/db/schema";
import { testDb } from "./helpers";

const NOW = Date.parse("2026-11-05T18:00:00Z");
const MIN = 60_000;

type Db = Awaited<ReturnType<typeof testDb>>;

async function addUser(db: Db, email: string, extra: Partial<typeof users.$inferInsert> = {}) {
  return (
    await db
      .insert(users)
      .values({ email, name: "Maria Santos", status: "active", passwordHash: await hashPassword("old password 123"), ...extra })
      .returning()
  )[0];
}

/** The emailed link, read back from the outbox as the recipient would see it. */
async function linkFor(db: Db, email: string) {
  const rows = await db.select().from(notifications).where(and(eq(notifications.recipient, email), eq(notifications.kind, "security")));
  const reset = rows.filter((n) => n.subject === "Reset your News Desk password").at(-1);
  const token = reset?.text.match(/\/reset-password\/([A-Za-z0-9_-]+)/)?.[1];
  return { token: token!, count: rows.filter((n) => n.subject === "Reset your News Desk password").length };
}

describe("self-service password reset", () => {
  let db: Db;
  beforeEach(async () => {
    db = await testDb();
  });

  it("emails a one-time link to an active account, and the new password works", async () => {
    const u = await addUser(db, "maria.santos@caedm.ca");
    const r = await requestPasswordReset("  Maria.Santos@caedm.ca ", db, NOW);
    expect(r.message).toBe(RESET_REQUESTED);
    const { token, count } = await linkFor(db, "maria.santos@caedm.ca");
    expect(count).toBe(1);
    expect(await inspectPasswordReset(token, db, NOW)).toMatchObject({ state: "valid", email: "maria.santos@caedm.ca", expiresAt: NOW + RESET_TTL_MS });

    // The reset table stores only a hash, and the audit log never sees the token. (The outbox copy holds the link until it is sent.)
    const stored = (await first(db.select().from(passwordResets)))!;
    expect(stored.tokenHash).not.toContain(token);
    expect(JSON.stringify(await db.select().from(auditLogs))).not.toContain(token);

    await db.insert(sessions).values([
      { userId: u.id, tokenHash: "s1", expiresAt: NOW + 86400_000, lastSeenAt: NOW },
      { userId: u.id, tokenHash: "s2", expiresAt: NOW + 86400_000, lastSeenAt: NOW },
    ]);
    await completePasswordReset({ token, password: "a brand new passphrase" }, db, NOW + MIN);

    await expect(authenticate("maria.santos@caedm.ca", "old password 123", db, NOW + 2 * MIN)).rejects.toThrow();
    expect((await authenticate("maria.santos@caedm.ca", "a brand new passphrase", db, NOW + 2 * MIN)).id).toBe(u.id);
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toHaveLength(0);
    expect(await inspectPasswordReset(token, db, NOW + 2 * MIN)).toMatchObject({ state: "used" });
    await expect(completePasswordReset({ token, password: "another passphrase!" }, db, NOW + 3 * MIN)).rejects.toThrow(/already used/);

    const notice = (await db.select().from(notifications).where(eq(notifications.recipient, "maria.santos@caedm.ca"))).find(
      (n) => n.subject === "Your News Desk password was reset",
    );
    expect(notice?.text).toContain("Sessions signed out: 2");
    const actions = (await db.select().from(auditLogs)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["auth.password_reset_requested", "auth.password_reset"]));
  });

  it("gives the same answer for unknown, invited and disabled accounts, and emails none of them", async () => {
    await addUser(db, "invited.person@caedm.ca", { status: "invited", passwordHash: null });
    await addUser(db, "disabled.person@caedm.ca", { status: "disabled" });
    for (const email of ["nobody.here@caedm.ca", "invited.person@caedm.ca", "disabled.person@caedm.ca"]) {
      expect(await requestPasswordReset(email, db, NOW)).toEqual({ message: RESET_REQUESTED, notificationId: null });
    }
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(await db.select().from(passwordResets)).toHaveLength(0);
    await expect(requestPasswordReset("someone@gmail.com", db, NOW)).rejects.toThrow(/work email/);
  });

  it("ignores repeats within 2 minutes and caps each person at 3 links an hour, without saying so", async () => {
    await addUser(db, "maria.santos@caedm.ca");
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    expect((await requestPasswordReset("maria.santos@caedm.ca", db, NOW + MIN)).notificationId).toBeNull();
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW + 3 * MIN);
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW + 6 * MIN);
    const fourth = await requestPasswordReset("maria.santos@caedm.ca", db, NOW + 9 * MIN);
    expect(fourth).toEqual({ message: RESET_REQUESTED, notificationId: null });
    expect((await linkFor(db, "maria.santos@caedm.ca")).count).toBe(3);
    // An hour later they can ask again.
    expect((await requestPasswordReset("maria.santos@caedm.ca", db, NOW + 61 * MIN)).notificationId).not.toBeNull();
  });

  it("stops accepting requests from the public form after the hourly cap", async () => {
    for (let i = 0; i < MAX_RESETS_PER_HOUR; i++) {
      const u = await addUser(db, `person${i}@caedm.ca`);
      await db.insert(passwordResets).values({ userId: u.id, tokenHash: `h${i}`, requestedBy: "self", expiresAt: NOW + RESET_TTL_MS, createdAt: NOW - MIN });
    }
    await expect(requestPasswordReset("person0@caedm.ca", db, NOW)).rejects.toThrow(/Too many reset requests/);
  });

  it("only the newest link works, and links expire after 60 minutes", async () => {
    await addUser(db, "maria.santos@caedm.ca");
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    const older = (await linkFor(db, "maria.santos@caedm.ca")).token;
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW + 5 * MIN);
    const second = (await linkFor(db, "maria.santos@caedm.ca")).token;
    expect(second).not.toBe(older);
    expect((await inspectPasswordReset(older, db, NOW + 6 * MIN)).state).toBe("replaced");
    await expect(completePasswordReset({ token: older, password: "a brand new passphrase" }, db, NOW + 6 * MIN)).rejects.toThrow();
    expect((await inspectPasswordReset(second, db, NOW + 5 * MIN + RESET_TTL_MS)).state).toBe("expired");
    await expect(completePasswordReset({ token: second, password: "a brand new passphrase" }, db, NOW + 5 * MIN + RESET_TTL_MS)).rejects.toThrow(
      /expired/,
    );
  });

  it("rejects weak passwords and garbage tokens, and keeps the link usable after a rejected password", async () => {
    await addUser(db, "maria.santos@caedm.ca");
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    const { token } = await linkFor(db, "maria.santos@caedm.ca");
    await expect(completePasswordReset({ token, password: "short" }, db, NOW)).rejects.toThrow(/at least 12/);
    expect((await inspectPasswordReset(token, db, NOW)).state).toBe("valid");
    for (const bad of ["", "abc", "../../etc/passwd", "x".repeat(300), `${token}x`]) {
      expect((await inspectPasswordReset(bad, db, NOW)).state).toBe("invalid");
    }
  });

  it("only one of two simultaneous uses of a link succeeds", async () => {
    await addUser(db, "maria.santos@caedm.ca");
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    const { token } = await linkFor(db, "maria.santos@caedm.ca");
    const results = await Promise.allSettled([
      completePasswordReset({ token, password: "first passphrase 1" }, db, NOW),
      completePasswordReset({ token, password: "second passphrase 2" }, db, NOW),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("clears a sign-in lockout", async () => {
    await addUser(db, "maria.santos@caedm.ca", { failedLogins: 5, lockedUntil: NOW + 15 * MIN });
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    await completePasswordReset({ token: (await linkFor(db, "maria.santos@caedm.ca")).token, password: "a brand new passphrase" }, db, NOW);
    const u = (await first(db.select().from(users).where(eq(users.email, "maria.santos@caedm.ca"))))!;
    expect(u).toMatchObject({ failedLogins: 0, lockedUntil: null });
  });

  it("a link stops working if the account is disabled before it's used", async () => {
    const u = await addUser(db, "maria.santos@caedm.ca");
    await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    const { token } = await linkFor(db, "maria.santos@caedm.ca");
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, u.id));
    expect((await inspectPasswordReset(token, db, NOW)).state).toBe("invalid");
    await expect(completePasswordReset({ token, password: "a brand new passphrase" }, db, NOW)).rejects.toThrow();
  });
});

describe("administrator-sent password reset", () => {
  let db: Db;
  beforeEach(async () => {
    db = await testDb();
  });

  it("emails the person a link that says who sent it, without exposing it to the administrator", async () => {
    const admin = await addUser(db, "admin.person@caedm.ca", { role: "admin", name: "Ruban Peppin" });
    await addUser(db, "maria.santos@caedm.ca");
    const target = (await first(db.select().from(users).where(eq(users.email, "maria.santos@caedm.ca"))))!;
    const r = await sendPasswordResetByAdmin(target.id, { id: admin.id, name: "Ruban Peppin" }, db, NOW);
    expect(r).toMatchObject({ email: "maria.santos@caedm.ca", expiresAt: NOW + RESET_TTL_MS });
    expect(JSON.stringify(r)).not.toMatch(/reset-password\//);
    const n = (await first(db.select().from(notifications).where(eq(notifications.id, r.notificationId))))!;
    expect(n.recipient).toBe("maria.santos@caedm.ca");
    expect(n.text).toContain("Ruban Peppin, a News Desk administrator, sent you this link");
    expect((await first(db.select().from(passwordResets)))!.requestedBy).toBe("admin");
    const a = (await first(db.select().from(auditLogs).where(eq(auditLogs.action, "auth.password_reset_requested"))))!;
    expect(a.userId).toBe(admin.id);
  });

  it("refuses self, invited and disabled accounts, and a repeat within 2 minutes", async () => {
    const admin = await addUser(db, "admin.person@caedm.ca", { role: "admin" });
    const invited = await addUser(db, "invited.person@caedm.ca", { status: "invited" });
    const disabled = await addUser(db, "disabled.person@caedm.ca", { status: "disabled" });
    const active = await addUser(db, "maria.santos@caedm.ca");
    const actor = { id: admin.id, name: "Admin" };
    await expect(sendPasswordResetByAdmin(admin.id, actor, db, NOW)).rejects.toThrow(/My account/);
    await expect(sendPasswordResetByAdmin(invited.id, actor, db, NOW)).rejects.toThrow(/invitation/);
    await expect(sendPasswordResetByAdmin(disabled.id, actor, db, NOW)).rejects.toThrow(/Re-enable/);
    await sendPasswordResetByAdmin(active.id, actor, db, NOW);
    await expect(sendPasswordResetByAdmin(active.id, actor, db, NOW + MIN)).rejects.toThrow(/less than 2 minutes ago/);
  });

  it("reset links are removed with the account", async () => {
    const admin = await addUser(db, "admin.person@caedm.ca", { role: "admin" });
    const active = await addUser(db, "maria.santos@caedm.ca");
    await sendPasswordResetByAdmin(active.id, { id: admin.id, name: "Admin" }, db, NOW);
    await deleteUser(active.id, admin.id, db, NOW);
    expect(await db.select().from(passwordResets)).toHaveLength(0);
  });
});

describe("reset links in the Email outbox", () => {
  let db: Db;
  beforeEach(async () => {
    db = await testDb();
  });
  afterEach(() => {
    setTransportOverride(null);
    for (const k of ["EMAIL_LIVE_SEND", "EMAIL_TRANSPORT", "SMTP_HOST"]) delete process.env[k];
    resetEnvCache();
  });

  it("only the recipient can see a security email; administrators only while email is simulated", () => {
    const reset = { kind: "security" as const, recipient: "maria.santos@caedm.ca" };
    expect(canViewNotification({ email: "maria.santos@caedm.ca", role: "member" }, reset)).toBe(true);
    expect(canViewNotification({ email: "someone.else@caedm.ca", role: "member" }, reset)).toBe(false);
    expect(canViewNotification({ email: "someone.else@caedm.ca", role: "manager" }, reset)).toBe(false);
    expect(canViewNotification({ email: "admin.person@caedm.ca", role: "admin" }, reset)).toBe(true);

    Object.assign(process.env, { EMAIL_LIVE_SEND: "true", EMAIL_TRANSPORT: "smtp", SMTP_HOST: "smtp.example.test" });
    resetEnvCache();
    expect(canViewNotification({ email: "admin.person@caedm.ca", role: "admin" }, reset)).toBe(false);
    expect(canViewNotification({ email: "maria.santos@caedm.ca", role: "member" }, reset)).toBe(true);
  });

  it("removes the link from the stored copy once the mail server accepts the email", async () => {
    setTransportOverride({ name: "test", send: async () => ({}) });
    await addUser(db, "maria.santos@caedm.ca");
    const { notificationId } = await requestPasswordReset("maria.santos@caedm.ca", db, NOW);
    const n = (await first(db.select().from(notifications).where(eq(notifications.id, notificationId!))))!;
    expect(n.status).toBe("sent");
    expect(`${n.html}${n.text}`).not.toMatch(/\/reset-password\/(?!link-removed-after-sending)/);
    expect(n.text).toContain("/reset-password/link-removed-after-sending");
    expect((await inspectPasswordReset("link-removed-after-sending", db, NOW)).state).toBe("invalid");
  });
});
