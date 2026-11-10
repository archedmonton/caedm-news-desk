import { and, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { audit } from "../audit";
import { first, getDb, type DB } from "../db/client";
import { notifications, passwordResets, sessions, users } from "../db/schema";
import { env, publicAppUrl } from "../env";
import { sha256 } from "../ingest/url";
import { dispatchNotification, type DeliveryMode } from "../notify/dispatch";
import { notifyPasswordChanged } from "../notify/personal";
import { renderPasswordReset } from "../notify/templates/emails";
import { isAllowedEmail } from "./access";
import { hashPassword, passwordProblem, randomToken } from "./password";

export const RESET_TTL_MS = 60 * 60_000;
/** One link per person per two minutes: anything faster is a double click or someone pressing repeatedly. */
export const RESET_REPEAT_GUARD_MS = 2 * 60_000;
export const MAX_RESETS_PER_USER_PER_HOUR = 3;
/** Public form: a global cap so it can't be used to flood mailboxes. */
export const MAX_RESETS_PER_HOUR = 30;

/** Shown whether or not an account exists, so the form can't be used to find out who has access. */
export const RESET_REQUESTED =
  "If that address belongs to a News Desk account, we've emailed it a link to reset the password. The link works for 60 minutes. Check your junk folder if it doesn't arrive within a few minutes.";

const HOUR = 3600_000;

async function issueReset(
  user: { id: number; email: string; name: string },
  requestedBy: { kind: "self" } | { kind: "admin"; id: number; name: string },
  db: DB,
  now: number,
) {
  const token = randomToken();
  const expiresAt = now + RESET_TTL_MS;
  const resetUrl = `${publicAppUrl()}/reset-password/${token}`;
  const rendered = renderPasswordReset({
    name: user.name,
    email: user.email,
    resetUrl,
    expiresAt,
    requestedBy: requestedBy.kind === "admin" ? requestedBy.name : null,
    appUrl: env().APP_URL,
    supportEmail: env().DEVELOPER_EMAIL,
  });
  return db.transaction(async (tx) => {
    // Only the newest link works.
    await tx
      .update(passwordResets)
      .set({ revokedAt: now })
      .where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt), isNull(passwordResets.revokedAt)));
    const [reset] = await tx
      .insert(passwordResets)
      .values({ userId: user.id, tokenHash: sha256(token), requestedBy: requestedBy.kind, expiresAt, createdAt: now })
      .returning({ id: passwordResets.id });
    const [n] = await tx
      .insert(notifications)
      .values({
        kind: "security",
        dedupeKey: `password-reset:${reset.id}`,
        recipient: user.email,
        ...rendered,
        status: "pending",
        meta: { userId: user.id, resetId: reset.id },
        createdAt: now,
      })
      .returning({ id: notifications.id });
    await audit(
      "auth.password_reset_requested",
      "user",
      user.id,
      requestedBy.kind === "admin" ? requestedBy.id : null,
      { by: requestedBy.kind, resetId: reset.id },
      tx,
    );
    return { notificationId: n.id, expiresAt };
  });
}

/**
 * "Forgot your password?" from the sign-in page. Always returns the same message: whether an account exists, is
 * disabled, or has hit its limit is never revealed. A link is only emailed to an active account's own address.
 */
export async function requestPasswordReset(
  emailRaw: string,
  db: DB = getDb(),
  now = Date.now(),
  delivery: DeliveryMode = "now",
): Promise<{ message: string; notificationId: number | null }> {
  const email = emailRaw.trim().toLowerCase();
  if (!isAllowedEmail(email)) throw new Error(`Please use your @${env().ALLOWED_EMAIL_DOMAIN} work email.`);
  const recent = (await first(
    db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(passwordResets)
      .where(and(eq(passwordResets.requestedBy, "self"), gte(passwordResets.createdAt, now - HOUR))),
  ))!.n;
  if (recent >= MAX_RESETS_PER_HOUR) throw new Error("Too many reset requests right now. Please try again later or contact support.");

  const generic = { message: RESET_REQUESTED, notificationId: null };
  const user = await first(db.select().from(users).where(eq(users.email, email)));
  if (!user || user.status !== "active") return generic;
  const mine = await db
    .select({ createdAt: passwordResets.createdAt })
    .from(passwordResets)
    .where(and(eq(passwordResets.userId, user.id), gte(passwordResets.createdAt, now - HOUR)));
  if (mine.length >= MAX_RESETS_PER_USER_PER_HOUR || mine.some((r) => r.createdAt > now - RESET_REPEAT_GUARD_MS)) return generic;

  const { notificationId } = await issueReset(user, { kind: "self" }, db, now);
  await dispatchNotification(notificationId, delivery, db, now);
  return { message: RESET_REQUESTED, notificationId };
}

/** An administrator emails someone a reset link from Team management. The administrator never sees the link. */
export async function sendPasswordResetByAdmin(
  userId: number,
  actor: { id: number; name: string },
  db: DB = getDb(),
  now = Date.now(),
  delivery: DeliveryMode = "now",
) {
  if (userId === actor.id) throw new Error("To change your own password, use My account.");
  const user = await first(db.select().from(users).where(eq(users.id, userId)));
  if (!user) throw new Error("User not found.");
  if (user.status !== "active") {
    throw new Error(user.status === "invited" ? "This person hasn't accepted their invitation yet. Send a new invitation instead." : "Re-enable this account first.");
  }
  const recent = await first(
    db
      .select({ id: passwordResets.id })
      .from(passwordResets)
      .where(and(eq(passwordResets.userId, userId), gt(passwordResets.createdAt, now - RESET_REPEAT_GUARD_MS))),
  );
  if (recent) throw new Error(`A reset link was sent to ${user.email} less than 2 minutes ago. Check Email outbox before sending another.`);
  const r = await issueReset(user, { kind: "admin", id: actor.id, name: actor.name }, db, now);
  await dispatchNotification(r.notificationId, delivery, db, now);
  return { ...r, email: user.email, name: user.name };
}

export type ResetState = "valid" | "expired" | "used" | "replaced" | "invalid";

/** Why a reset link can or can't be used, for a clear message on the reset page. */
export async function inspectPasswordReset(token: string, db: DB = getDb(), now = Date.now()) {
  const row = /^[A-Za-z0-9_-]{16,200}$/.test(token)
    ? await first(
        db
          .select({ r: passwordResets, email: users.email, status: users.status })
          .from(passwordResets)
          .innerJoin(users, eq(users.id, passwordResets.userId))
          .where(eq(passwordResets.tokenHash, sha256(token))),
      )
    : undefined;
  if (!row || row.status !== "active") return { state: "invalid" as const };
  const { r } = row;
  const state: ResetState = r.usedAt ? "used" : r.revokedAt ? "replaced" : r.expiresAt <= now ? "expired" : "valid";
  return { state, email: row.email, expiresAt: r.expiresAt };
}

/**
 * Sets the new password from a valid link. The link works once; every session is ended (whoever had the old
 * password is signed out), any lockout is cleared, and a security email confirms the change.
 */
export async function completePasswordReset(input: { token: string; password: string }, db: DB = getDb(), now = Date.now(), delivery: DeliveryMode = "now") {
  const invalid = "This reset link is invalid, expired or already used. Request a new one.";
  const problem = passwordProblem(input.password);
  if (problem) throw new Error(problem);
  const check = await inspectPasswordReset(input.token, db, now);
  if (check.state !== "valid") throw new Error(invalid);
  const passwordHash = await hashPassword(input.password);
  const done = await db.transaction(async (tx) => {
    // Conditional update keeps the link single-use even if two requests race.
    const [used] = await tx
      .update(passwordResets)
      .set({ usedAt: now })
      .where(
        and(
          eq(passwordResets.tokenHash, sha256(input.token)),
          isNull(passwordResets.usedAt),
          isNull(passwordResets.revokedAt),
          gt(passwordResets.expiresAt, now),
        ),
      )
      .returning({ userId: passwordResets.userId });
    if (!used) throw new Error(invalid);
    const [user] = await tx
      .update(users)
      .set({ passwordHash, failedLogins: 0, lockedUntil: null, updatedAt: now })
      .where(and(eq(users.id, used.userId), eq(users.status, "active")))
      .returning({ id: users.id, email: users.email, name: users.name });
    if (!user) throw new Error(invalid);
    const ended = await tx.delete(sessions).where(eq(sessions.userId, user.id)).returning({ id: sessions.id });
    await tx
      .update(passwordResets)
      .set({ revokedAt: now })
      .where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt), isNull(passwordResets.revokedAt)));
    await audit("auth.password_reset", "user", user.id, user.id, { sessionsEnded: ended.length }, tx);
    return { user, sessionsEnded: ended.length };
  });
  await notifyPasswordChanged(done.user, done.sessionsEnded, db, now, delivery, "reset");
  return done.user.id;
}
