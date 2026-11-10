import { can } from "../auth/permissions";
import type { SessionUser } from "../auth/session";
import type { Notification } from "../db/schema";
import { liveEmailStatus } from "./transport";

/**
 * Who may see an email in the Email outbox (list, message page and status endpoint).
 * - Invitations and access requests hold sign-up links or personal details: administrators only.
 * - Security notices (password reset links, password changes) are personal: the recipient only. While email is
 *   simulated the outbox is the only "mailbox", so administrators can see them too; with live email they can't,
 *   so nobody but the recipient can ever use a reset link.
 */
export function canViewNotification(user: Pick<SessionUser, "email" | "role">, n: Pick<Notification, "kind" | "recipient">) {
  if (n.kind === "invite" || n.kind === "access_request") return can(user.role, "manage_staff");
  if (n.kind === "security") return n.recipient === user.email || (can(user.role, "manage_staff") && !liveEmailStatus().live);
  return can(user.role, "read_news");
}

/** Reset links are removed from the stored copy once the mail server has accepted the email. */
export function redactResetLinks(s: string) {
  return s.replace(/\/reset-password\/[A-Za-z0-9_-]{16,}/g, "/reset-password/link-removed-after-sending");
}
