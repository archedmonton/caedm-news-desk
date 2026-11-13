import { eq } from "drizzle-orm";
import { Archive, ArrowRight, Check, CheckCircle2, CircleAlert, Clock, ExternalLink, Inbox, Newspaper, Pencil, UserPlus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessRequestsCard } from "@/components/access-requests";
import { Avatar } from "@/components/avatar";
import { CategoryBadge, HEALTH_LABEL, HealthBadge, PriorityBadge, SampleBadge, StatusBadge, VerificationBadge } from "@/components/badges";
import { HelpHint, HelpTrigger } from "@/components/help";
import { EmptyState, StatusButton } from "@/components/story-row";
import { Button, Card, CardHeader } from "@/components/ui/primitives";
import { can } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { first, getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { briefScheduleLabel } from "@/lib/notify/brief-schedule";
import { NEWS_TOPICS, TOPIC_SHORT, topicsSummary, type NewsTopic } from "@/lib/notify/topics";
import { getDashboard, type DashboardStory } from "@/lib/queries";
import { listAccessRequests } from "@/lib/requests";
import { getSettings } from "@/lib/settings";
import { healthSummary, sourceHealth } from "@/lib/source-health";
import { edmontonDateKey, formatDateTime, formatLongDate, formatRelative } from "@/lib/time";
import { cn, GEO_LABELS, param } from "@/lib/utils";

export const metadata: Metadata = { title: "Overview" };

const TABS: (NewsTopic | "all")[] = ["all", ...NEWS_TOPICS.filter((t) => t !== "other")];
const ALERT_CHOICE = { all: "Critical and high priority", p0: "Critical only", none: "Off" } as const;

function Metric({
  label,
  value,
  context,
  href,
  tone,
  testId,
}: {
  label: string;
  value: React.ReactNode;
  context: React.ReactNode;
  href: string;
  tone?: "alert" | "warn" | "ok";
  testId: string;
}) {
  return (
    <Link
      href={href}
      data-testid={testId}
      className={cn(
        "group flex min-w-0 flex-col rounded-xl border border-line bg-surface px-4 py-3.5 transition-colors hover:border-maroon-200 hover:bg-maroon-50/30",
        tone === "alert" && "border-p0/30",
      )}
    >
      <span className="text-[13px] font-medium text-muted">{label}</span>
      <span
        className={cn(
          "mt-1 font-serif text-[2rem] font-semibold leading-none tabular-nums text-ink",
          tone === "alert" && "text-p0",
          tone === "warn" && "text-p1",
          tone === "ok" && "text-emerald-800",
        )}
      >
        {value}
      </span>
      <span className="mt-1.5 text-xs leading-snug text-muted">{context}</span>
    </Link>
  );
}

function When({ at, now, detected }: { at: number; now: number; detected?: boolean }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={formatDateTime(at)}>
      {detected ? "Found " : ""}
      {formatRelative(at, now)}
    </time>
  );
}

function PriorityStory({ s, now, canReview, canPrioritize }: { s: DashboardStory; now: number; canReview: boolean; canPrioritize: boolean }) {
  const at = s.publishedAt ?? s.firstDetectedAt;
  return (
    <article
      data-testid="priority-story"
      className={cn("relative border-l-4 px-5 py-4", s.priority === "P0" ? "border-l-p0 bg-p0-soft/40" : "border-l-p1")}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <PriorityBadge priority={s.priority} overridden={s.priorityOverridden} />
        <StatusBadge status={s.reviewStatus} />
        <CategoryBadge category={s.category} />
        <VerificationBadge status={s.verificationStatus} sensitive={s.sensitive} />
        {s.isSample ? <SampleBadge /> : null}
      </div>
      <h3 className="mt-2 font-serif text-lg font-semibold leading-snug text-ink">
        <Link href={`/news/${s.id}`} className="hover:text-maroon-800 hover:underline">
          {s.title}
        </Link>
      </h3>
      {s.description ? <p className="mt-1 line-clamp-3 max-w-3xl text-sm leading-relaxed text-muted">{s.description}</p> : null}
      <p className="mt-2 text-[13px] text-muted">
        <span className="font-medium text-ink">{s.sourceName}</span> · <When at={at} now={now} detected={!s.publishedAt} /> · {GEO_LABELS[s.geoRelevance]}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-line/70 pt-2">
        <Button asChild variant="ghost" size="xs">
          <a href={s.url} target="_blank" rel="noopener noreferrer" aria-label={`Open original source: ${s.title}`}>
            <ExternalLink /> Original
          </a>
        </Button>
        {canReview && s.reviewStatus === "new" ? <StatusButton storyId={s.id} status="reviewing" label="Mark reviewed" icon={<Check />} /> : null}
        {canReview ? (
          <Button asChild variant="ghost" size="xs">
            <Link href={`/news/${s.id}#follow-up`} aria-label={`Assign follow-up: ${s.title}`}>
              <UserPlus /> Assign follow-up
            </Link>
          </Button>
        ) : null}
        {canPrioritize ? (
          <Button asChild variant="ghost" size="xs">
            <Link href={`/news/${s.id}#change-priority`} aria-label={`Change priority: ${s.title}`}>
              <Pencil /> Change priority
            </Link>
          </Button>
        ) : null}
        {canReview ? <StatusButton storyId={s.id} status="archived" label="Archive" icon={<Archive />} /> : null}
      </div>
    </article>
  );
}

function LatestStory({ s, now }: { s: DashboardStory; now: number }) {
  const at = s.publishedAt ?? s.firstDetectedAt;
  return (
    <article data-testid="latest-story" className="flex gap-3 px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <h3 className="text-[15px] font-semibold leading-snug text-ink">
          <Link href={`/news/${s.id}`} className="hover:text-maroon-800 hover:underline">
            {s.title}
          </Link>
        </h3>
        {s.description ? <p className="mt-0.5 line-clamp-2 text-sm leading-relaxed text-muted">{s.description}</p> : null}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <PriorityBadge priority={s.priority} overridden={s.priorityOverridden} compact />
          <span className="font-medium text-ink">{s.sourceName}</span>
          <span aria-hidden>·</span>
          <When at={at} now={now} detected={!s.publishedAt} />
          <span aria-hidden>·</span>
          <CategoryBadge category={s.category} />
        </div>
      </div>
      <Button asChild variant="ghost" size="icon" className="shrink-0 text-muted">
        <a href={s.url} target="_blank" rel="noopener noreferrer" aria-label={`Open original source: ${s.title}`} title="Open the original">
          <ExternalLink />
        </a>
      </Button>
    </article>
  );
}

function FollowUpItem({ f, now, showAssignee }: { f: Awaited<ReturnType<typeof getDashboard>>["followUps"]["mine"][number]; now: number; showAssignee?: boolean }) {
  const overdue = f.dueAt != null && f.dueAt < now;
  return (
    <li className="flex items-start gap-2.5 py-2.5">
      {showAssignee && f.assigneeId ? (
        <Avatar person={{ id: f.assigneeId, name: f.assignee, email: f.assigneeEmail, avatarVersion: f.assigneeAvatar }} size={24} className="mt-0.5" />
      ) : (
        <PriorityBadge priority={f.priority} compact />
      )}
      <div className="min-w-0">
        <Link href={`/news/${f.storyId}#follow-up`} className="line-clamp-2 text-sm font-medium leading-snug text-ink hover:underline">
          {f.title}
        </Link>
        <p className={cn("text-xs", overdue ? "font-medium text-p0" : "text-muted")}>
          {showAssignee ? `${f.assignee || f.assigneeEmail || "Unassigned"} · ` : ""}
          {f.dueAt ? `${overdue ? "Overdue, was due" : "Due"} ${formatDateTime(f.dueAt)}` : "No due date"}
        </p>
      </div>
    </li>
  );
}

export default async function OverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const tabParam = param(sp, "topic");
  const topic = (TABS as string[]).includes(tabParam) ? (tabParam as NewsTopic | "all") : "all";
  const now = Date.now();
  const [o, me, settings] = await Promise.all([
    getDashboard(user, topic, now),
    first(getDb().select().from(users).where(eq(users.id, user.id))),
    getSettings(),
  ]);
  const requests = can(user.role, "manage_staff") ? await listAccessRequests("dashboard") : [];
  const canReview = can(user.role, "review_news");
  const canPrioritize = can(user.role, "change_priority");
  const m = o.metrics;
  const health = healthSummary(o.sources, now);
  const problems = o.sources.filter((s) => ["stale", "degraded", "failing", "pending"].includes(sourceHealth(s, now)));
  // The daily cron (~8 AM) plus live refresh while staff are signed in keep this well under a day.
  const refreshLate = !o.tick || now - o.tick.lastTickAt > 26 * 3600_000;
  const status = o.tick?.error
    ? { tone: "bad", label: "The last refresh failed" }
    : refreshLate
      ? { tone: "warn", label: "Scheduled refresh delayed" }
      : health.failing || health.degraded || health.stale
        ? { tone: "warn", label: `${health.failing + health.degraded + health.stale} of ${health.monitored} sources need attention` }
        : { tone: "ok", label: "Monitoring normally" };
  const sourceIssues = [
    health.stale ? `${health.stale} stale` : null,
    health.failing + health.degraded ? `${health.failing + health.degraded} with errors` : null,
    health.pending ? `${health.pending} awaiting first check` : null,
  ].filter(Boolean);
  const weekAgo = edmontonDateKey(now - 7 * 24 * 3600_000);

  return (
    <>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-serif text-[1.75rem] font-semibold tracking-tight text-ink">Overview</h1>
          <p className="mt-1 text-sm text-muted">
            <span className="font-medium text-ink">{formatLongDate(now)}</span> · Edmonton · What needs attention in Catholic news today.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <p
            data-testid="monitoring-status"
            data-tone={status.tone}
            className={cn(
              "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[13px]",
              status.tone === "ok" && "border-emerald-200 bg-emerald-50 text-emerald-900",
              status.tone === "warn" && "border-amber-200 bg-amber-50 text-amber-900",
              status.tone === "bad" && "border-p0/30 bg-p0-soft text-p0",
            )}
          >
            <span className={cn("size-2 rounded-full", status.tone === "ok" ? "bg-emerald-600" : status.tone === "warn" ? "bg-amber-500" : "bg-p0")} aria-hidden />
            <span className="font-medium">{status.label}</span>
            <span className="opacity-80">· News updated {o.lastCollectedAt ? <When at={o.lastCollectedAt} now={now} /> : "never"}</span>
          </p>
          <HelpTrigger label="Help: about this dashboard" />
          <HelpTrigger view="feature" variant="ghost" />
        </div>
      </header>

      {sp.welcome ? (
        <div role="status" className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <strong>Welcome to CAEDM News Desk. Your account is ready.</strong> Next, choose when you&apos;d like your news brief and which alerts
          you want in{" "}
          <Link href="/notifications" className="font-medium underline underline-offset-2">
            Notifications &amp; alerts
          </Link>
          , and add a photo in{" "}
          <Link href="/account" className="font-medium underline underline-offset-2">
            My account
          </Link>
          .
        </div>
      ) : null}

      {requests.length ? (
        <div className="mb-6">
          <AccessRequestsCard rows={requests} title="People asking to join" />
        </div>
      ) : null}

      {refreshLate || o.tick?.error || o.failedDeliveries ? (
        <div className="mb-6 space-y-2">
          {o.tick?.error ? (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-p0/25 bg-p0-soft px-4 py-3 text-sm text-p0">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                The last news refresh ({formatRelative(o.tick.lastTickAt, now)}) stopped with an error: {o.tick.error}. Stories found earlier are still
                shown. An administrator can check the Sources page.
              </span>
            </div>
          ) : refreshLate ? (
            <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <Clock className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {o.tick ? `The scheduled refresh last ran ${formatRelative(o.tick.lastTickAt, now)}.` : "The scheduled refresh hasn't run yet."} The
                daily 8 AM run may not be reaching the app; an administrator should check the Vercel Cron logs and the CRON_SECRET setting.
              </span>
            </div>
          ) : null}
          {o.failedDeliveries ? (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-p0/25 bg-p0-soft px-4 py-3 text-sm text-p0">
              <Inbox className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {o.failedDeliveries} email {o.failedDeliveries === 1 ? "delivery has" : "deliveries have"} failed in the last 7 days.{" "}
                <Link href="/outbox" className="underline">
                  Open outbox
                </Link>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <section aria-label="Summary" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Metric
          testId="metric-new"
          label="New in the last 24 h"
          value={m.newStories}
          context={
            m.newStories ? `${m.newHigh} high priority${m.baseline24h ? ` · plus ${m.baseline24h} older items from a first sync` : ""}` : "Nothing new found yet today"
          }
          href="/news?sort=detected"
        />
        <Metric
          testId="metric-priority"
          label="Priority stories open"
          value={m.priorityOpen}
          context={m.priorityOpen ? `${m.criticalOpen} critical · not yet covered or archived` : "No P0 or P1 stories open"}
          href="/news?priority=high&status=open&sort=priority"
          tone={m.criticalOpen ? "alert" : m.priorityOpen ? "warn" : undefined}
        />
        <Metric
          testId="metric-review"
          label="Awaiting review"
          value={m.awaitingReview}
          context={m.awaitingReview ? `Still New, last 7 days${m.awaitingSensitive ? ` · ${m.awaitingSensitive} sensitive or unverified` : ""}` : "Everything relevant has been looked at"}
          href={`/news?priority=relevant&status=new&from=${weekAgo}`}
          tone={m.awaitingSensitive ? "warn" : undefined}
        />
        <Metric
          testId="metric-follow-ups"
          label="Open follow-ups"
          value={o.followUps.open}
          context={`${o.followUps.mine.length} yours · ${o.followUps.overdue.length ? `${o.followUps.overdue.length} overdue` : "none overdue"}`}
          href="/follow-ups"
          tone={o.followUps.overdue.length ? "alert" : undefined}
        />
        <Metric
          testId="metric-sources"
          label="Sources healthy"
          value={
            <>
              {health.healthy}
              <span className="text-xl text-subtle">/{health.monitored}</span>
            </>
          }
          context={`${sourceIssues.length ? sourceIssues.join(" · ") : "All monitored sources OK"}${health.disabled ? ` · ${health.disabled} turned off` : ""}`}
          href="/sources"
          tone={health.failing ? "alert" : sourceIssues.length ? "warn" : "ok"}
        />
      </section>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          <Card aria-labelledby="priority-heading" className="overflow-hidden">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <h2 id="priority-heading" className="font-serif text-xl font-semibold text-maroon-800">
                    Priority news
                  </h2>
                  <HelpHint topic="priorities" label="What the priorities mean" />
                </div>
                <p className="mt-0.5 text-[13px] text-muted">Critical (P0) and high (P1) stories that aren&apos;t covered or archived yet, most serious first.</p>
              </div>
              <Link href="/news?priority=high&status=open&sort=priority" className="flex items-center gap-1 text-sm font-medium text-cobalt-700 hover:underline">
                All priority news <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </div>
            {o.priority.length ? (
              <div className="divide-y divide-line">
                {o.priority.map((s) => (
                  <PriorityStory key={s.id} s={s} now={now} canReview={canReview} canPrioritize={canPrioritize} />
                ))}
              </div>
            ) : (
              <EmptyState title="No open priority stories" icon={<CheckCircle2 className="size-6" />}>
                New P0 and P1 developments appear here first, and people who chose alerts get an email.
              </EmptyState>
            )}
            {m.priorityOpen > o.priority.length ? (
              <Link
                href="/news?priority=high&status=open&sort=priority"
                className="block border-t border-line px-5 py-2.5 text-center text-sm font-medium text-cobalt-700 hover:bg-paper"
              >
                {m.priorityOpen - o.priority.length} more open priority {m.priorityOpen - o.priority.length === 1 ? "story" : "stories"}
              </Link>
            ) : null}
          </Card>

          <Card aria-labelledby="latest-heading">
            <div className="border-b border-line px-5 pt-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="latest-heading" className="font-serif text-xl font-semibold text-ink">
                    Latest Catholic news
                  </h2>
                  <p className="mt-0.5 text-[13px] text-muted">P0 to P2 stories from the last 72 hours, newest first. Priority news above isn&apos;t repeated.</p>
                </div>
                <Link href="/news" className="flex items-center gap-1 text-sm font-medium text-cobalt-700 hover:underline">
                  News Feed <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              </div>
              <nav aria-label="Latest news by topic" className="-mb-px mt-3 flex gap-1 overflow-x-auto">
                {TABS.map((t) => {
                  const active = t === topic;
                  const n = t === "all" ? o.recentTotal : o.topicCounts[t];
                  return (
                    <Link
                      key={t}
                      href={t === "all" ? "/" : `/?topic=${t}`}
                      scroll={false}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors",
                        active ? "border-maroon-700 font-semibold text-maroon-800" : "border-transparent text-muted hover:border-line hover:text-ink",
                      )}
                    >
                      {t === "all" ? "All" : TOPIC_SHORT[t]}
                      <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", active ? "bg-maroon-50 text-maroon-800" : "bg-paper text-subtle")}>
                        {n}
                      </span>
                    </Link>
                  );
                })}
              </nav>
            </div>
            {o.latest.length ? (
              <div className="divide-y divide-line">
                {o.latest.map((s) => (
                  <LatestStory key={s.id} s={s} now={now} />
                ))}
              </div>
            ) : (
              <EmptyState title={topic === "all" ? "No recent stories" : `No recent ${TOPIC_SHORT[topic]} stories`} icon={<Newspaper className="size-6" />}>
                {topic === "all" ? "Stories appear after sources are checked." : "Try another topic, or open the News Feed for older stories."}
              </EmptyState>
            )}
            <Link href="/news" className="block border-t border-line px-5 py-2.5 text-center text-sm font-medium text-cobalt-700 hover:bg-paper">
              Open the full News Feed
            </Link>
          </Card>
        </div>

        <div className="grid min-w-0 gap-6 lg:grid-cols-2 xl:grid-cols-1">
          <Card aria-labelledby="fu-heading">
            <CardHeader
              title={<span id="fu-heading">Follow-ups</span>}
              action={
                <Link href="/follow-ups" className="flex items-center gap-1 text-sm text-cobalt-700 hover:underline">
                  All <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              }
            />
            <dl className="grid grid-cols-3 divide-x divide-line border-b border-line text-center">
              {[
                ["Open", o.followUps.open, ""],
                ["Overdue", o.followUps.overdue.length, o.followUps.overdue.length ? "text-p0" : ""],
                ["Due in 7 days", o.followUps.dueSoon.length, ""],
              ].map(([label, n, cls]) => (
                <div key={label as string} className="px-2 py-3">
                  <dt className="text-[11px] font-medium uppercase tracking-wide text-subtle">{label}</dt>
                  <dd className={cn("font-serif text-xl font-semibold tabular-nums text-ink", cls as string)}>{n}</dd>
                </div>
              ))}
            </dl>
            <div className="px-5 py-3">
              <h3 className="text-[13px] font-semibold text-ink">Assigned to me</h3>
              {o.followUps.mine.length ? (
                <ul className="divide-y divide-line">
                  {o.followUps.mine.slice(0, 4).map((f) => (
                    <FollowUpItem key={f.storyId} f={f} now={now} />
                  ))}
                </ul>
              ) : (
                <p className="py-2 text-sm text-muted">Nothing is assigned to you.</p>
              )}
              {o.followUps.overdue.some((f) => f.assigneeId !== user.id) ? (
                <>
                  <h3 className="mt-3 text-[13px] font-semibold text-ink">Overdue on the team</h3>
                  <ul className="divide-y divide-line">
                    {o.followUps.overdue
                      .filter((f) => f.assigneeId !== user.id)
                      .slice(0, 3)
                      .map((f) => (
                        <FollowUpItem key={f.storyId} f={f} now={now} showAssignee />
                      ))}
                  </ul>
                </>
              ) : null}
            </div>
          </Card>

          <Card aria-labelledby="monitoring-heading">
            <CardHeader
              title={<span id="monitoring-heading">News monitoring</span>}
              help={<HelpHint topic="source-health" label="Source health and checks" />}
              action={
                <Link href="/sources" className="flex items-center gap-1 text-sm text-cobalt-700 hover:underline">
                  Sources <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              }
            />
            <dl className="grid grid-cols-4 divide-x divide-line border-b border-line text-center" data-testid="monitoring-counts">
              {[
                ["Healthy", health.healthy, "text-emerald-800"],
                ["Stale", health.stale, health.stale ? "text-p1" : ""],
                ["Errors", health.failing + health.degraded, health.failing + health.degraded ? "text-p0" : ""],
                ["Off", health.disabled, "text-muted"],
              ].map(([label, n, cls]) => (
                <div key={label as string} className="px-1 py-3">
                  <dt className="text-[11px] font-medium uppercase tracking-wide text-subtle">{label}</dt>
                  <dd className={cn("font-serif text-xl font-semibold tabular-nums text-ink", cls as string)}>{n}</dd>
                </div>
              ))}
            </dl>
            <div className="space-y-1 px-5 py-3 text-[13px] text-muted">
              <p>
                News last collected: <span className="text-ink">{o.lastCollectedAt ? <When at={o.lastCollectedAt} now={now} /> : "never"}</span>
              </p>
              <p>
                Background refresh: <span className="text-ink">{o.tick ? <When at={o.tick.lastTickAt} now={now} /> : "not yet run"}</span>
                {o.tick?.error ? <span className="text-p0"> (failed)</span> : null}
              </p>
            </div>
            {problems.length ? (
              <ul className="divide-y divide-line border-t border-line" aria-label="Sources needing attention">
                {problems.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                    <div className="min-w-0">
                      <Link href={`/sources/${s.id}`} className="block truncate font-medium text-ink hover:underline">
                        {s.name}
                      </Link>
                      <div className="text-xs text-subtle">
                        Last success {formatRelative(s.lastSuccessAt, now)}
                        {s.consecutiveFailures ? ` · ${s.consecutiveFailures} failed ${s.consecutiveFailures === 1 ? "check" : "checks"}` : ""}
                      </div>
                    </div>
                    <HealthBadge health={sourceHealth(s, now)} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="border-t border-line px-5 py-2.5 text-[13px] text-emerald-800">
                {health.monitored ? `All ${health.monitored} monitored sources are ${HEALTH_LABEL.healthy.toLowerCase()}.` : "No sources are being monitored."}
              </p>
            )}
          </Card>

          {me ? (
            <Card aria-labelledby="my-emails-heading" className="lg:col-span-2 xl:col-span-1">
              <div className="flex items-start justify-between gap-3 px-5 py-4 text-sm">
                <div className="min-w-0 space-y-1">
                  <h2 id="my-emails-heading" className="text-[15px] font-semibold text-ink">
                    My emails
                  </h2>
                  <p className="text-muted">
                    Brief:{" "}
                    <span className="text-ink">
                      {me.notifyDigest ? `${briefScheduleLabel(me, settings.digestTime)} · ${topicsSummary(me.briefTopics)}` : "Off"}
                    </span>
                  </p>
                  <p className="text-muted">
                    Alerts: <span className="text-ink">{ALERT_CHOICE[me.notifyAlerts]}</span>
                  </p>
                </div>
                <Link href="/notifications" className="shrink-0 text-sm text-cobalt-700 hover:underline">
                  Change
                </Link>
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
