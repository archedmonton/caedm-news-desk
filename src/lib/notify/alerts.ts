import { and, eq, gte, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { first, getDb, type DB } from "../db/client";
import { notifications, notificationStories, sources, stories, users } from "../db/schema";
import { env } from "../env";
import { getSettings } from "../settings";
import { isWithinLocalWindow } from "../time";
import { deliverNotification } from "./deliver";
import { renderAlert, type EmailStory } from "./templates/emails";
import { matchesTopics, storyTopics, type NewsTopic } from "./topics";

const DETECTION_WINDOW_H = 6;
const PUBLICATION_WINDOW_H = 72;
const MAX_STORIES_PER_ALERT = 10;

export type AlertCandidate = EmailStory & { held?: string; topics: NewsTopic[] };

export type AlertEvaluation = {
  enabled: boolean;
  inWindow: boolean;
  /** Active people who receive alerts (P0 and P1, or P0 only). */
  subscribers: number;
  eligible: AlertCandidate[];
  held: AlertCandidate[];
  blockedReason: string | null;
};

type Subscriber = { id: number; email: string; notifyAlerts: "all" | "p0" | "none"; alertTopics: string[] | null };

async function alertSubscribers(db: DB): Promise<Subscriber[]> {
  return await db
    .select({ id: users.id, email: users.email, notifyAlerts: users.notifyAlerts, alertTopics: users.alertTopics })
    .from(users)
    .where(and(eq(users.status, "active"), inArray(users.notifyAlerts, ["all", "p0"])));
}

/** A person's share of an alert: P0 always; P1 only if they chose it, and only on their topics if they limited them. */
export function storiesFor(sub: Pick<Subscriber, "notifyAlerts" | "alertTopics">, batch: AlertCandidate[]) {
  return batch.filter(
    (s) => s.priority === "P0" || (sub.notifyAlerts === "all" && (!sub.alertTopics || matchesTopics(s.topics, sub.alertTopics))),
  );
}

/** Alerts already sent to this person; older rows may list several recipients. */
async function alertsSentTo(db: DB, email: string, since: number) {
  return (await first(
    db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(notifications)
      .where(
        and(
          eq(notifications.kind, "alert"),
          inArray(notifications.status, ["pending", "sending", "sent", "simulated", "failed", "unknown"]),
          gte(notifications.createdAt, since),
          sql`${email} = any(string_to_array(replace(${notifications.recipient}, ' ', ''), ','))`,
        ),
      ),
  ))!.n;
}

/** Which stories would be alerted right now, and why others are held. Pure read. */
export async function evaluateAlerts(db: DB = getDb(), now = Date.now()): Promise<AlertEvaluation> {
  const s = await getSettings(db);
  const alerted = db.select({ id: notificationStories.storyId }).from(notificationStories).where(eq(notificationStories.kind, "alert"));
  const rows = await db
    .select({ s: stories, publisher: sources.name, orgType: sources.orgType })
    .from(stories)
    .innerJoin(sources, eq(sources.id, stories.sourceId))
    .where(
      and(
        inArray(stories.priority, ["P0", "P1"]),
        ne(stories.reviewStatus, "archived"),
        notInArray(stories.id, alerted),
        or(
          // Human override to P0/P1 makes a story eligible regardless of age/baseline.
          eq(stories.priorityOverridden, true),
          and(
            eq(stories.alertSuppressed, false),
            gte(stories.firstDetectedAt, now - DETECTION_WINDOW_H * 3600_000),
            or(isNull(stories.publishedAt), gte(stories.publishedAt, now - PUBLICATION_WINDOW_H * 3600_000)),
          ),
        ),
      ),
    )
    .orderBy(stories.priority, sql`${stories.firstDetectedAt} desc`);

  const candidates: AlertCandidate[] = rows.map(({ s: r, publisher, orgType }) => ({
    id: r.id,
    title: r.title,
    url: r.canonicalUrl,
    description: r.description,
    publisher,
    publishedAt: r.publishedAt,
    firstDetectedAt: r.firstDetectedAt,
    priority: r.priority,
    sensitive: r.sensitive,
    verificationStatus: r.verificationStatus,
    priorityReason: r.priorityReason,
    topics: storyTopics({ category: r.category, geoRelevance: r.geoRelevance, orgType }),
  }));

  const inWindow = isWithinLocalWindow(now, s.alertWindowStart, s.alertWindowEnd);
  const eligible: AlertCandidate[] = [];
  const held: AlertCandidate[] = [];
  for (const c of candidates) {
    if (!inWindow && !(c.priority === "P0" && s.alertP0BypassWindow)) {
      held.push({ ...c, held: `Outside alert hours (${s.alertWindowStart}–${s.alertWindowEnd})` });
    } else eligible.push(c);
  }
  const subscribers = (await alertSubscribers(db)).length;
  const blockedReason = s.alertsEnabled ? null : "Alerts are turned off for everyone (Settings → Notification policies)";
  return { enabled: s.alertsEnabled, inWindow, subscribers, eligible, held, blockedReason };
}

export type AlertRunResult =
  | { status: "none" | "disabled" }
  | { status: "rate_limited"; skippedStoryIds: number[]; reason: string }
  | { status: "created"; notificationIds: number[]; storyIds: number[]; recipients: number };

/**
 * Email each subscriber the eligible stories they chose. Each story is alerted at most once (notification_stories),
 * and deterministic dedupe keys prevent duplicate sends after restarts. Flood limits apply per person: someone over
 * their limit gets a skipped record instead, and the stories appear in their next brief.
 */
export async function processAlerts(db: DB = getDb(), now = Date.now()): Promise<AlertRunResult> {
  const ev = await evaluateAlerts(db, now);
  if (!ev.enabled) return { status: "disabled" };
  if (!ev.eligible.length) return { status: "none" };
  const s = await getSettings(db);
  const batch = ev.eligible.slice(0, MAX_STORIES_PER_ALERT);
  const ids = batch.map((b) => b.id).sort((a, b) => a - b);
  const subs = await alertSubscribers(db);

  const plans: { sub: Subscriber; stories: AlertCandidate[]; blocked: string | null }[] = [];
  for (const sub of subs) {
    const mine = storiesFor(sub, batch);
    if (!mine.length) continue;
    const blocked =
      (await alertsSentTo(db, sub.email, now - 3600_000)) >= s.alertMaxPerHour
        ? `Hourly alert limit reached (${s.alertMaxPerHour})`
        : (await alertsSentTo(db, sub.email, now - 24 * 3600_000)) >= s.alertMaxPerDay
          ? `Daily alert limit reached (${s.alertMaxPerDay})`
          : null;
    plans.push({ sub, stories: mine, blocked });
  }
  const routed = new Set(plans.flatMap((p) => p.stories.map((st) => st.id)));
  const unrouted = ids.filter((id) => !routed.has(id));
  const nobody = subs.length ? "No one's alert choices include these stories" : "No one has turned on high-priority alerts";

  const created = await db.transaction(async (tx) => {
    const link = async (notificationId: number, storyIds: number[]) => {
      for (const storyId of storyIds) await tx.insert(notificationStories).values({ notificationId, storyId, kind: "alert" }).onConflictDoNothing();
    };
    const pending: number[] = [];
    for (const p of plans) {
      const theirIds = p.stories.map((st) => st.id).sort((a, b) => a - b);
      const rendered = p.blocked ? null : renderAlert({ now, stories: p.stories, appUrl: env().APP_URL });
      const row = (
        await tx
          .insert(notifications)
          .values({
            kind: "alert",
            dedupeKey: `${p.blocked ? "alert-skipped" : "alert"}:${p.sub.id}:${theirIds.join(",")}`,
            recipient: p.sub.email,
            subject: rendered?.subject ?? `Alert held: ${theirIds.length} high-priority ${theirIds.length === 1 ? "story" : "stories"}`,
            html: rendered?.html ?? "",
            text: rendered?.text ?? "",
            status: p.blocked ? "skipped" : "pending",
            lastError: p.blocked ? `${p.blocked}. The stories stay on the dashboard and appear in this person's next brief.` : null,
            meta: { storyIds: theirIds, userId: p.sub.id, sensitive: p.stories.some((st) => st.sensitive) },
            createdAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: notifications.id })
      )[0];
      if (!row) continue;
      await link(row.id, theirIds);
      if (!p.blocked) pending.push(row.id);
    }
    if (unrouted.length) {
      // Recorded so the history explains it and the stories aren't reconsidered once they're stale.
      const row = (
        await tx
          .insert(notifications)
          .values({
            kind: "alert",
            dedupeKey: `alert-skipped:${unrouted.join(",")}`,
            recipient: "",
            subject: `Alert not sent: ${unrouted.length} high-priority ${unrouted.length === 1 ? "story" : "stories"}`,
            status: "skipped",
            lastError: `${nobody}. The stories stay on the dashboard and appear in personal briefs.`,
            meta: { storyIds: unrouted },
            createdAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: notifications.id })
      )[0];
      if (row) await link(row.id, unrouted);
    }
    return pending;
  });

  for (const id of created) await deliverNotification(id, db, now);
  if (created.length) return { status: "created", notificationIds: created, storyIds: ids, recipients: created.length };
  return { status: "rate_limited", skippedStoryIds: ids, reason: plans.find((p) => p.blocked)?.blocked ?? nobody };
}
