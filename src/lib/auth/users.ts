import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { audit } from "../audit";
import { first, getDb, type DB } from "../db/client";
import {
  accessRequests,
  applicationSettings,
  auditLogs,
  featureRequests,
  followUpNotes,
  followUps,
  invitations,
  notifications,
  storyPriorityHistory,
  sessions,
  sources,
  users,
  type NotificationStatus,
  type Role,
} from "../db/schema";
import { env, publicAppUrl } from "../env";
import { sha256 } from "../ingest/url";
import { dispatchNotification, type DeliveryMode } from "../notify/dispatch";
import { notifyPasswordChanged } from "../notify/personal";
import { MON_TO_FRI } from "../notify/brief-schedule";
import { renderInvite } from "../notify/templates/emails";
import { cleanTopics, NEWS_TOPICS } from "../notify/topics";
import { isAllowedEmail } from "./access";
import { hashPassword, passwordProblem, randomToken, verifyPassword } from "./password";
import { can } from "./permissions";

export const INVITE_TTL_MS = 72 * 3600_000;
export const MAX_FAILED = 5;
export const LOCK_MS = 15 * 60_000;

/** A second invitation to the same address this soon is almost always a double submit or a retried request. */
export const INVITE_REPEAT_GUARD_MS = 2 * 60_000;

/** Postgres unique violation (both drivers; Drizzle may wrap the driver error). */
const isUniqueViolation = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "23505" || err?.cause?.code === "23505";
};

export type InvitationResult = {
  userId: number;
  email: string;
  /** Null when this was a repeat of an operation that already ran (the token is never stored, only its hash). */
  inviteUrl: string | null;
  notificationId: number;
  expiresAt: number | null;
  duplicate: boolean;
  deliveryStatus: NotificationStatus;
};

/**
 * Creates (or replaces) an invitation and its email. `opId` is a per-click id from the form: repeating the same
 * operation (double click, retry after a timeout) returns the first result instead of sending another email.
 * Database work is one transaction; the email is sent afterwards (`delivery`), never inside the transaction.
 */
export async function createInvitation(
  input: {
    email: string;
    name?: string;
    role: Role;
    invitedBy: { id: number; name: string } | null;
    opId?: string;
    delivery?: DeliveryMode;
  },
  db: DB = getDb(),
  now = Date.now(),
): Promise<InvitationResult> {
  const email = input.email.trim().toLowerCase();
  if (!isAllowedEmail(email)) throw new Error(`Only @${env().ALLOWED_EMAIL_DOMAIN} addresses can be invited.`);
  const baseUrl = publicAppUrl();
  const dedupeKey = input.opId ? `invite-op:${input.opId}` : null;
  const repeat = async () => {
    const prior = dedupeKey ? await first(db.select().from(notifications).where(eq(notifications.dedupeKey, dedupeKey))) : undefined;
    if (!prior) return null;
    const userId = Number(prior.meta?.userId);
    return { userId, email: prior.recipient, inviteUrl: null, notificationId: prior.id, expiresAt: null, duplicate: true, deliveryStatus: prior.status };
  };
  const already = await repeat();
  if (already) return already;

  const recent = await first(
    db
      .select({ id: notifications.id, createdAt: notifications.createdAt })
      .from(notifications)
      .where(
        and(
          eq(notifications.kind, "invite"),
          eq(notifications.recipient, email),
          gt(notifications.createdAt, now - INVITE_REPEAT_GUARD_MS),
          inArray(notifications.status, ["pending", "sending", "sent", "simulated", "unknown"]),
        ),
      ),
  );
  if (recent) {
    throw new Error(
      `An invitation was sent to ${email} less than 2 minutes ago. Check it in Email outbox → Invitations before sending another.`,
    );
  }

  const token = randomToken();
  const expiresAt = now + INVITE_TTL_MS;
  const inviteUrl = `${baseUrl}/invite/${token}`;
  let created: { userId: number; notificationId: number };
  try {
    created = await db.transaction(async (tx) => {
      const existing = await first(tx.select().from(users).where(eq(users.email, email)));
      if (existing?.status === "active") throw new Error(
          "That person already has an active account. If they've forgotten their password, use Send reset link in the staff list.",
        );
      const role: Role = existing?.isDeveloper ? "admin" : input.role;
      // The name personalises the email and pre-fills the sign-up form; the invitee can correct it there.
      const name = input.name?.trim().slice(0, 100) || existing?.name || "";
      let userId: number;
      if (existing) {
        userId = existing.id;
        await tx.update(users).set({ name, role, status: "invited", updatedAt: now }).where(eq(users.id, userId));
      } else {
        [{ id: userId }] = await tx
          .insert(users)
          .values({ email, name, role, status: "invited", createdAt: now, updatedAt: now })
          .returning({ id: users.id });
      }
      // A new invitation replaces any outstanding one, so only the latest link works.
      await tx
        .update(invitations)
        .set({ revokedAt: now })
        .where(and(eq(invitations.email, email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
      await tx.insert(invitations).values({ email, role, tokenHash: sha256(token), invitedBy: input.invitedBy?.id ?? null, expiresAt, createdAt: now });
      const rendered = renderInvite({
        name,
        email,
        inviteUrl,
        role,
        invitedBy: input.invitedBy?.name || "A CAEDM News Desk administrator",
        expiresAt,
        appUrl: baseUrl,
        support: { name: env().DEVELOPER_NAME, email: env().DEVELOPER_EMAIL },
      });
      const [n] = await tx
        .insert(notifications)
        .values({
          kind: "invite",
          dedupeKey: dedupeKey ?? `invite:${sha256(token).slice(0, 24)}`,
          recipient: email,
          ...rendered,
          status: "pending",
          meta: { userId, op: input.opId },
          createdAt: now,
        })
        .returning({ id: notifications.id });
      await audit("user.invited", "user", userId, input.invitedBy?.id ?? null, { email, name, role, op: input.opId }, tx);
      return { userId, notificationId: n.id };
    });
  } catch (e) {
    // The same operation committed concurrently (two identical requests in flight): report that one.
    if (isUniqueViolation(e)) {
      const concurrent = await repeat();
      if (concurrent) return concurrent;
    }
    throw e;
  }
  const delivered = await dispatchNotification(created.notificationId, input.delivery ?? "now", db, now);
  return { ...created, email, inviteUrl, expiresAt, duplicate: false, deliveryStatus: delivered?.status ?? "pending" };
}

/** Why an invitation link can or can't be used, for a clear message on the sign-up page. */
export type InvitationState = "valid" | "expired" | "used" | "replaced" | "invalid";

export async function inspectInvitation(token: string, db: DB = getDb(), now = Date.now()) {
  const inv = /^[A-Za-z0-9_-]{16,200}$/.test(token)
    ? await first(db.select().from(invitations).where(eq(invitations.tokenHash, sha256(token))))
    : undefined;
  if (!inv) return { state: "invalid" as const };
  const state: InvitationState = inv.acceptedAt ? "used" : inv.revokedAt ? "replaced" : inv.expiresAt <= now ? "expired" : "valid";
  const user = await first(db.select({ name: users.name, status: users.status }).from(users).where(eq(users.email, inv.email)));
  return { state, invitation: inv, name: user?.name ?? "", accountActive: user?.status === "active" };
}

export async function findInvitation(token: string, db: DB = getDb(), now = Date.now()) {
  return first(
    db
      .select()
      .from(invitations)
      .where(
        and(eq(invitations.tokenHash, sha256(token)), isNull(invitations.acceptedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, now)),
      ),
  );
}

export async function acceptInvitation(input: { token: string; name: string; password: string }, db: DB = getDb(), now = Date.now()) {
  const inv = await findInvitation(input.token, db, now);
  if (!inv) throw new Error("This invitation is invalid, expired or already used.");
  const problem = passwordProblem(input.password);
  if (problem) throw new Error(problem);
  const name = normalizeDisplayName(input.name);
  const passwordHash = await hashPassword(input.password);
  const user = await first(db.select().from(users).where(eq(users.email, inv.email)));
  if (!user) throw new Error("Invited account no longer exists.");
  await db.transaction(async (tx) => {
    // Conditional update keeps the token single-use even if two requests race.
    const used = await tx
      .update(invitations)
      .set({ acceptedAt: now })
      .where(and(eq(invitations.id, inv.id), isNull(invitations.acceptedAt)))
      .returning({ id: invitations.id });
    if (!used.length) throw new Error("This invitation is invalid, expired or already used.");
    await tx
      .update(users)
      .set({ name, passwordHash, role: inv.role, status: "active", failedLogins: 0, lockedUntil: null, updatedAt: now })
      .where(eq(users.id, user.id));
  });
  await audit("user.invitation_accepted", "user", user.id, user.id, { email: inv.email }, db);
  return user.id;
}

export async function authenticate(emailRaw: string, password: string, db: DB = getDb(), now = Date.now()) {
  const email = emailRaw.trim().toLowerCase();
  const user = await first(db.select().from(users).where(eq(users.email, email)));
  const generic = "Email or password is incorrect.";
  if (!user || user.status !== "active") {
    await verifyPassword(password, null);
    throw new Error(generic);
  }
  if (user.lockedUntil && user.lockedUntil > now) throw new Error("Too many failed attempts. Try again in 15 minutes.");
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    const failed = user.failedLogins + 1;
    await db
      .update(users)
      .set({ failedLogins: failed, lockedUntil: failed >= MAX_FAILED ? now + LOCK_MS : null })
      .where(eq(users.id, user.id));
    await audit("auth.login_failed", "user", user.id, null, { failed }, db);
    throw new Error(generic);
  }
  await audit("auth.login", "user", user.id, user.id, undefined, db);
  return user;
}

async function assertNotDeveloper(userId: number, db: DB) {
  const target = await first(db.select().from(users).where(eq(users.id, userId)));
  if (!target) throw new Error("User not found.");
  if (target.isDeveloper) throw new Error("The developer administrator account is protected and cannot be changed here.");
}

export async function setUserStatus(userId: number, status: "active" | "disabled", actorId: number, db: DB = getDb()) {
  if (userId === actorId && status === "disabled") throw new Error("You cannot disable your own account.");
  await assertNotDeveloper(userId, db);
  await db.update(users).set({ status, updatedAt: Date.now() }).where(eq(users.id, userId));
  if (status === "disabled") await db.delete(sessions).where(eq(sessions.userId, userId));
  await audit(`user.${status === "disabled" ? "disabled" : "enabled"}`, "user", userId, actorId, undefined, db);
}

/** Administrators may promote anyone (including to administrator) and demote other administrators, never themselves. */
export async function setUserRole(userId: number, role: Role, actorId: number, db: DB = getDb()) {
  if (userId === actorId) throw new Error("You cannot change your own role. Ask another administrator.");
  await assertNotDeveloper(userId, db);
  const before = await first(db.select({ role: users.role }).from(users).where(eq(users.id, userId)));
  await db.update(users).set({ role, updatedAt: Date.now() }).where(eq(users.id, userId));
  await audit("user.role_changed", "user", userId, actorId, { from: before?.role, role }, db);
}

/**
 * Permanently removes an account (or an unaccepted invitation). Their past work stays: follow-ups, notes,
 * priority changes and audit entries are kept but no longer linked to a person, and assigned follow-ups become
 * unassigned. The email address can be invited again later.
 */
export async function deleteUser(userId: number, actorId: number, db: DB = getDb(), now = Date.now()) {
  if (userId === actorId) throw new Error("You cannot delete your own account.");
  await assertNotDeveloper(userId, db);
  const target = await first(db.select().from(users).where(eq(users.id, userId)));
  if (!target) throw new Error("User not found.");
  await db.transaction(async (tx) => {
    await tx.update(followUps).set({ assigneeId: null, updatedAt: now }).where(eq(followUps.assigneeId, userId));
    await tx.update(followUps).set({ createdBy: null }).where(eq(followUps.createdBy, userId));
    await tx.update(followUpNotes).set({ authorId: null }).where(eq(followUpNotes.authorId, userId));
    await tx.update(storyPriorityHistory).set({ changedBy: null }).where(eq(storyPriorityHistory.changedBy, userId));
    await tx.update(sources).set({ verifiedBy: null }).where(eq(sources.verifiedBy, userId));
    await tx.update(invitations).set({ invitedBy: null }).where(eq(invitations.invitedBy, userId));
    await tx
      .update(invitations)
      .set({ revokedAt: now })
      .where(and(eq(invitations.email, target.email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
    await tx.update(applicationSettings).set({ updatedBy: null }).where(eq(applicationSettings.updatedBy, userId));
    await tx.update(accessRequests).set({ reviewedBy: null }).where(eq(accessRequests.reviewedBy, userId));
    await tx.update(featureRequests).set({ requesterId: null }).where(eq(featureRequests.requesterId, userId));
    // Keep accountability: the audit trail still says who did what, by email.
    await tx
      .update(auditLogs)
      .set({ userId: null, details: sql`coalesce(${auditLogs.details}, '{}'::jsonb) || jsonb_build_object('formerUser', ${target.email}::text)` })
      .where(eq(auditLogs.userId, userId));
    await tx.delete(users).where(eq(users.id, userId));
  });
  await audit("user.deleted", "user", userId, actorId, { email: target.email, name: target.name, role: target.role, status: target.status }, db);
}

export type NotificationPreferences = {
  notifyDigest: boolean;
  /** "HH:MM" Edmonton, or null to follow the default brief time. */
  digestTime?: string | null;
  /** Bitmask, bit 0 = Sunday. */
  briefWeekdays?: number;
  briefTopics?: string[];
  notifyAlerts: "all" | "p0" | "none";
  /** Limits P1 alerts to these topics; null = every topic. */
  alertTopics?: string[] | null;
  notifyAssignments: boolean;
  notifyAccessRequests: boolean;
};

export const MAX_NAME_LENGTH = 100;

/** Trims and collapses spaces. Rejects empty names, email addresses and characters that could disguise a name. */
export function normalizeDisplayName(raw: string) {
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name) throw new Error("Please enter your name.");
  if (name.length > MAX_NAME_LENGTH) throw new Error(`Please keep your name to ${MAX_NAME_LENGTH} characters or fewer.`);
  if (/[\p{Cc}‪-‮⁦-⁩<>]/u.test(name)) throw new Error("Your name can't include symbols such as < or >.");
  if (name.includes("@")) throw new Error("Please enter your name, not an email address.");
  if (!/\p{L}/u.test(name)) throw new Error("Your name needs at least one letter.");
  return name;
}

/** Only the name changes: email, role and permissions are never touched here. */
export async function updateOwnProfile(userId: number, nameRaw: string, db: DB = getDb()) {
  const name = normalizeDisplayName(nameRaw);
  const before = await first(db.select({ name: users.name }).from(users).where(eq(users.id, userId)));
  if (!before) throw new Error("Account not found.");
  if (before.name !== name) {
    await db.update(users).set({ name, updatedAt: Date.now() }).where(eq(users.id, userId));
    await audit("account.updated", "user", userId, userId, { from: before.name, name }, db);
  }
  return name;
}

/**
 * Every email goes to the person's own sign-in address; they only choose what they receive. The older
 * digest_days/digest_scope columns are kept in step, so a rollback still honours the choice.
 */
export async function updateOwnNotifications(userId: number, prefs: NotificationPreferences, db: DB = getDb()) {
  const me = await first(db.select({ role: users.role, briefWeekdays: users.briefWeekdays, briefTopics: users.briefTopics }).from(users).where(eq(users.id, userId)));
  if (!me) throw new Error("Account not found.");
  const briefWeekdays = (prefs.briefWeekdays ?? me.briefWeekdays) & 127;
  const briefTopics = cleanTopics(prefs.briefTopics ?? me.briefTopics);
  if (prefs.notifyDigest && !briefWeekdays) throw new Error("Choose at least one day for your news brief, or turn the brief off.");
  if (prefs.notifyDigest && !briefTopics.length) throw new Error("Choose at least one kind of news for your brief, or turn the brief off.");
  const alertTopics = prefs.alertTopics == null ? null : NEWS_TOPICS.filter((t) => prefs.alertTopics!.includes(t));
  if (alertTopics && !alertTopics.length) throw new Error("Choose at least one topic for high-priority alerts, or show me alerts on every topic.");
  const values = {
    notifyDigest: prefs.notifyDigest,
    digestTime: prefs.digestTime ?? null,
    // An off brief keeps its last days and topics, so turning it back on restores them.
    briefWeekdays: briefWeekdays || me.briefWeekdays,
    briefTopics: briefTopics.length ? briefTopics : me.briefTopics,
    digestDays: briefWeekdays === MON_TO_FRI ? ("weekdays" as const) : ("daily" as const),
    digestScope: briefTopics.includes("other") ? ("all" as const) : ("catholic" as const),
    notifyAlerts: prefs.notifyAlerts,
    alertTopics,
    notifyAssignments: prefs.notifyAssignments,
    // Only administrators handle access requests.
    notifyAccessRequests: can(me.role, "manage_staff") ? prefs.notifyAccessRequests : false,
  };
  await db.update(users).set({ ...values, updatedAt: Date.now() }).where(eq(users.id, userId));
  await audit("account.notifications_updated", "user", userId, userId, values, db);
}

/**
 * Changes the signed-in user's own password. Wrong current passwords count towards the sign-in lockout, so a
 * hijacked session can't be used to guess the password. Every other session of the account is signed out.
 */
export async function changePassword(
  input: {
    userId: number;
    currentPassword: string;
    newPassword: string;
    keepSessionHash?: string | null;
    delivery?: DeliveryMode;
  },
  db: DB = getDb(),
  now = Date.now(),
) {
  const user = await first(db.select().from(users).where(eq(users.id, input.userId)));
  if (!user || user.status !== "active") throw new Error("Account not found.");
  if (!user.passwordHash) throw new Error("This account has no password yet. Ask an administrator for an invitation.");
  if (user.lockedUntil && user.lockedUntil > now) throw new Error("Too many failed attempts. Try again in 15 minutes.");
  if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
    const failed = user.failedLogins + 1;
    await db
      .update(users)
      .set({
        failedLogins: failed,
        lockedUntil: failed >= MAX_FAILED ? now + LOCK_MS : null,
      })
      .where(eq(users.id, user.id));
    await audit("user.password_change_failed", "user", user.id, user.id, { failed }, db);
    throw new Error("Your current password is incorrect.");
  }
  const problem = passwordProblem(input.newPassword);
  if (problem) throw new Error(problem);
  if (input.newPassword === input.currentPassword) throw new Error("Choose a new password that is different from your current one.");
  const passwordHash = await hashPassword(input.newPassword);
  const otherSessionsEnded = await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash, failedLogins: 0, lockedUntil: null, updatedAt: now }).where(eq(users.id, user.id));
    const others = input.keepSessionHash
      ? and(eq(sessions.userId, user.id), ne(sessions.tokenHash, input.keepSessionHash))
      : eq(sessions.userId, user.id);
    return (await tx.delete(sessions).where(others).returning({ id: sessions.id })).length;
  });
  await audit("user.password_changed", "user", user.id, user.id, { otherSessionsEnded }, db);
  await notifyPasswordChanged(user, otherSessionsEnded, db, now, input.delivery);
  return { otherSessionsEnded };
}
