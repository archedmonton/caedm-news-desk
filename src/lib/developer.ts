import { and, asc, eq } from "drizzle-orm";
import { audit } from "./audit";
import { verifyPassword } from "./auth/password";
import { first, getDb, type DB } from "./db/client";
import { notifications, users } from "./db/schema";
import { env, isProduction } from "./env";
import { dispatchNotification, type DeliveryMode } from "./notify/dispatch";
import { renderDeveloperAccess } from "./notify/templates/emails";

/** Help & support contact shown in the app and the recipient of feature requests. */
export function developerContact() {
  return { name: env().DEVELOPER_NAME, email: env().DEVELOPER_EMAIL.toLowerCase() };
}

/** The developer named by DEVELOPER_EMAIL is restored on every deploy, so their access can't be removed in the app. */
export const isPrimaryDeveloper = (email: string) => email.toLowerCase() === developerContact().email;

export async function listDevelopers(db: DB = getDb()) {
  return db
    .select({ id: users.id, name: users.name, email: users.email, status: users.status, lastLoginAt: users.lastLoginAt })
    .from(users)
    .where(eq(users.isDeveloper, true))
    .orderBy(asc(users.name));
}

/**
 * Confirms it's really the developer at the keyboard before a change of this weight. Accounts without a password
 * only exist with development sign-in, which production never allows.
 */
async function confirmPassword(actorId: number, password: string, db: DB) {
  const actor = await first(db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, actorId)));
  if (!actor?.passwordHash) {
    if (isProduction()) throw new Error("Set a password on your account first.");
    return;
  }
  if (!(await verifyPassword(password, actor.passwordHash))) throw new Error("That isn't your current password.");
}

/** Makes an active staff member a developer: an administrator with developer tools whom other administrators can't change. */
export async function grantDeveloper(
  input: { userId: number; password: string },
  actor: { id: number; name: string },
  db: DB = getDb(),
  now = Date.now(),
  delivery: DeliveryMode = "now",
) {
  await confirmPassword(actor.id, input.password, db);
  const target = await first(db.select().from(users).where(eq(users.id, input.userId)));
  if (!target) throw new Error("That person no longer has an account.");
  if (target.isDeveloper) throw new Error(`${target.name || target.email} is already a developer.`);
  if (target.status !== "active") throw new Error("Only someone who has signed up and isn't disabled can become a developer.");

  const notificationId = await db.transaction(async (tx) => {
    await tx.update(users).set({ role: "admin", isDeveloper: true, updatedAt: now }).where(eq(users.id, target.id));
    await audit("user.developer_granted", "user", target.id, actor.id, { email: target.email, previousRole: target.role }, tx);
    const rendered = renderDeveloperAccess({
      name: target.name || target.email,
      grantedBy: actor.name,
      when: now,
      appUrl: env().APP_URL,
      supportEmail: developerContact().email,
    });
    const [n] = await tx
      .insert(notifications)
      .values({ kind: "security", dedupeKey: `developer-granted:${target.id}:${now}`, recipient: target.email, ...rendered, status: "pending", meta: { userId: target.id }, createdAt: now })
      .returning({ id: notifications.id });
    return n.id;
  });
  await dispatchNotification(notificationId, delivery, db, now);
  return { email: target.email, name: target.name, notificationId };
}

/** Developer tools go; the person stays an administrator. Nobody removes their own access, so one developer always remains. */
export async function revokeDeveloper(userId: number, actorId: number, db: DB = getDb()) {
  if (userId === actorId) throw new Error("You can't remove your own developer access. Ask another developer.");
  const target = await first(db.select().from(users).where(and(eq(users.id, userId), eq(users.isDeveloper, true))));
  if (!target) throw new Error("That person isn't a developer.");
  if (isPrimaryDeveloper(target.email)) {
    throw new Error("This is the primary developer, set by DEVELOPER_EMAIL in Vercel. Change that setting and redeploy to hand over.");
  }
  await db.update(users).set({ isDeveloper: false, updatedAt: Date.now() }).where(eq(users.id, userId));
  await audit("user.developer_revoked", "user", userId, actorId, { email: target.email }, db);
  return { email: target.email, name: target.name };
}
