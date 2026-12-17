import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { audit } from "./audit";
import { first, getDb, type DB } from "./db/client";
import { announcements, notifications, users, type AnnouncementAudience } from "./db/schema";
import { env } from "./env";
import { dispatchNotification, dispatchNotifications, type DeliveryMode } from "./notify/dispatch";
import { renderAnnouncement, type AnnouncementContent } from "./notify/templates/announcement";
import { RELEASES } from "./releases";

export const MAX_ANNOUNCEMENT_RECIPIENTS = 500;

export const AUDIENCE_LABELS: Record<AnnouncementAudience, string> = {
  active: "Everyone signed up",
  invited: "Invited, not signed up yet",
  everyone: "Everyone signed up or invited",
  selected: "People I choose",
};

/** Disabled accounts never receive announcements, whatever the audience. */
export async function announcementRecipients(audience: AnnouncementAudience, selectedIds: number[] = [], db: DB = getDb()) {
  const statuses = audience === "active" ? ["active" as const] : audience === "invited" ? ["invited" as const] : ["active" as const, "invited" as const];
  if (audience === "selected" && !selectedIds.length) return [];
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(inArray(users.status, statuses), audience === "selected" ? inArray(users.id, selectedIds) : undefined))
    .orderBy(users.name);
}

export async function audienceChoices(db: DB = getDb()) {
  return db
    .select({ id: users.id, name: users.name, email: users.email, status: users.status })
    .from(users)
    .where(ne(users.status, "disabled"))
    .orderBy(users.name);
}

const sender = () => env().ANNOUNCEMENT_FROM;

/** One copy, to the developer only, marked as a test. */
export async function sendAnnouncementTest(
  content: AnnouncementContent,
  actor: { id: number; name: string; email: string },
  db: DB = getDb(),
  now = Date.now(),
  delivery: DeliveryMode = "now",
) {
  const rendered = renderAnnouncement(content, { recipientName: actor.name, appUrl: env().APP_URL, test: true });
  const [n] = await db
    .insert(notifications)
    .values({
      kind: "announcement",
      dedupeKey: `announcement-test:${actor.id}:${now}`,
      recipient: actor.email,
      ...rendered,
      status: "pending",
      meta: { test: true, userId: actor.id, from: sender(), replyTo: actor.email },
      createdAt: now,
    })
    .returning({ id: notifications.id });
  await audit("announcement.test_sent", "notification", n.id, actor.id, { subject: content.subject }, db);
  await dispatchNotification(n.id, delivery, db, now);
  return n.id;
}

/**
 * Sends a personal copy to each recipient (nobody sees anyone else's address). Replies go to the developer who
 * sent it. Repeating the same click returns the first result instead of sending twice.
 */
export async function sendAnnouncement(
  input: AnnouncementContent & { audience: AnnouncementAudience; selectedIds?: number[]; opId?: string },
  actor: { id: number; name: string; email: string },
  db: DB = getDb(),
  now = Date.now(),
  delivery: DeliveryMode = "now",
) {
  if (input.opId) {
    const done = await first(db.select().from(announcements).where(eq(announcements.opId, input.opId)));
    if (done) return { id: done.id, recipients: done.recipientCount, duplicate: true };
  }
  const people = await announcementRecipients(input.audience, input.selectedIds, db);
  if (!people.length) throw new Error("Nobody matches that choice of recipients.");
  if (people.length > MAX_ANNOUNCEMENT_RECIPIENTS) throw new Error(`Announcements go to at most ${MAX_ANNOUNCEMENT_RECIPIENTS} people at a time.`);
  const content: AnnouncementContent = {
    subject: input.subject,
    heading: input.heading,
    body: input.body,
    buttonLabel: input.buttonLabel || null,
    buttonUrl: input.buttonUrl || null,
    signOff: input.signOff,
  };

  const { id, ids } = await db.transaction(async (tx) => {
    const [a] = await tx
      .insert(announcements)
      .values({ ...content, opId: input.opId ?? null, audience: input.audience, recipientCount: people.length, sentBy: actor.id, sentAt: now })
      .returning({ id: announcements.id });
    const rows = await tx
      .insert(notifications)
      .values(
        people.map((p) => ({
          kind: "announcement" as const,
          dedupeKey: `announcement:${a.id}:${p.id}`,
          recipient: p.email,
          ...renderAnnouncement(content, { recipientName: p.name, appUrl: env().APP_URL }),
          status: "pending" as const,
          meta: { announcementId: a.id, userId: p.id, from: sender(), replyTo: actor.email },
          createdAt: now,
        })),
      )
      .returning({ id: notifications.id });
    await audit("announcement.sent", "announcement", a.id, actor.id, { subject: content.subject, audience: input.audience, recipients: people.length }, tx);
    return { id: a.id, ids: rows.map((r) => r.id) };
  });
  await dispatchNotifications(ids, delivery, db, now);
  return { id, recipients: people.length, duplicate: false };
}

export async function getAnnouncement(id: number, db: DB = getDb()) {
  return first(db.select().from(announcements).where(eq(announcements.id, id)));
}

/** Sent announcements, newest first, with how their copies are doing. */
export async function announcementHistory(db: DB = getDb(), limit = 20) {
  const list = await db
    .select({ a: announcements, sentByName: users.name })
    .from(announcements)
    .leftJoin(users, eq(users.id, announcements.sentBy))
    .orderBy(desc(announcements.sentAt))
    .limit(limit);
  if (!list.length) return [];
  const counts = await db
    .select({
      id: sql<number>`(${notifications.meta}->>'announcementId')::int`.mapWith(Number),
      status: notifications.status,
      n: sql<number>`count(*)`.mapWith(Number),
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.kind, "announcement"),
        inArray(sql`(${notifications.meta}->>'announcementId')::int`, list.map((l) => l.a.id)),
      ),
    )
    .groupBy(sql`1`, notifications.status);
  return list.map(({ a, sentByName }) => {
    const mine = counts.filter((c) => c.id === a.id);
    const count = (...s: string[]) => mine.filter((c) => s.includes(c.status)).reduce((t, c) => t + c.n, 0);
    return {
      ...a,
      sentByName,
      delivered: count("sent", "simulated"),
      waiting: count("pending", "sending"),
      problems: count("failed", "unknown"),
    };
  });
}

export type AnnouncementTemplate = { key: string; label: string; content: Omit<AnnouncementContent, "signOff"> };

/** Starting points on the Announcements page. The developer edits everything before sending. */
export function announcementTemplates(appUrl: string): AnnouncementTemplate[] {
  const latest = RELEASES[0];
  return [
    {
      key: "testers",
      label: "Welcome testers",
      content: {
        subject: "CAEDM News Desk is ready for testing",
        heading: "CAEDM News Desk is ready for testing",
        buttonLabel: "Open CAEDM News Desk",
        buttonUrl: appUrl,
        body: `You're receiving this because you've been enrolled as a tester for **CAEDM News Desk**, the Communications team's news-monitoring service. It gathers news from trusted Catholic and community sources, highlights what needs attention, and can email you a daily news brief.

It's now ready for you to try. Your feedback over the next few weeks will shape what we finish before everyone starts using it.

## Getting started
1. **Accept your invitation.** Open the email titled "Your invitation to join CAEDM News Desk", choose **Accept invitation**, and create a password of at least 12 characters. The link works for 3 days; if it has expired, reply to this email and we'll send a new one.
2. **Sign in any time** at [${appUrl.replace(/^https?:\/\//, "")}](${appUrl}) with your work email and password, on a computer or a phone.
3. **Forgotten your password?** Choose **Forgot your password?** on the sign-in page and a reset link is emailed to you.

## What you can do
- **Overview:** what needs attention today, your follow-ups, and whether every news source is working.
- **News Feed:** monitored news with a priority on every story. Search, filter, open the original article and mark stories reviewed.
- **Follow-ups:** assign a story to a colleague with a due date and keep notes on it.
- **Your news brief:** a morning email of what's new. Choose the days, time and topics under **Notifications & alerts**.
- **Priority alerts:** an email as soon as a critical or high-priority story appears. They're off until you turn them on.
- **Help:** choose **Help** on any page, or open the **User guide** from the menu.

## What the priorities mean
- {P0} Serious, time-sensitive news directly involving the Archdiocese or a local Catholic institution.
- {P1} Important local Catholic, education, healthcare or policy news that needs timely review.
- {P2} Relevant community news, events and routine announcements.
- {P3} Context, including routine international news.

## What we'd like you to try
- Set up your news brief and alerts under **Notifications & alerts**, then check the emails arrive when you expect them.
- Use the **News Feed** for a few days. Do the priorities look right? Is anything important missing?
- Assign a follow-up to yourself or a colleague and add a note.
- Try it on your phone as well as your computer.

**Found a problem or have an idea?** Choose **Request a feature** in the menu, or simply reply to this email.

Thank you for helping us get this right.`,
      },
    },
    {
      key: "release",
      label: `What's new in ${latest.version}`,
      content: {
        subject: `What's new in CAEDM News Desk ${latest.version}`,
        heading: latest.title,
        buttonLabel: "See what's new",
        buttonUrl: `${appUrl}/about`,
        body: `CAEDM News Desk has been updated to version ${latest.version}. Here's what has changed:

${latest.highlights
  .filter((h) => !h.startsWith("For developers"))
  .map((h) => `- ${h}`)
  .join("\n")}

You don't need to do anything: the changes are already live the next time you open News Desk. The full history is on the **About** page.`,
      },
    },
    { key: "blank", label: "Blank", content: { subject: "", heading: "", buttonLabel: "Open CAEDM News Desk", buttonUrl: appUrl, body: "" } },
  ];
}
