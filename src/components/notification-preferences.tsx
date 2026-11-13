"use client";

import { BellRing, Eye, Lock, Mailbox, Newspaper, ShieldCheck } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { SaveBarForm, type ActionState } from "@/components/forms";
import { HelpHint } from "@/components/help";
import { Badge, Card, Select, Switch } from "@/components/ui/primitives";
import { BRIEF_TIMES, EVERY_DAY, formatClock, MON_TO_FRI, sendsOn, WEEKDAYS, weekdaysLabel } from "@/lib/notify/brief-schedule";
import { CATHOLIC_TOPICS, NEWS_TOPICS, TOPIC_HINTS, TOPIC_LABELS, topicsSummary, type NewsTopic } from "@/lib/notify/topics";

export type NotificationPrefs = {
  notifyDigest: boolean;
  digestTime: string | null;
  briefWeekdays: number;
  briefTopics: string[];
  notifyAlerts: "all" | "p0" | "none";
  alertTopics: string[] | null;
  notifyAssignments: boolean;
  notifyAccessRequests: boolean;
};

export type NotificationPolicy = {
  digestEnabled: boolean;
  defaultTime: string;
  alertsEnabled: boolean;
  alertWindowStart: string;
  alertWindowEnd: string;
  p0AnyTime: boolean;
  maxPerHour: number;
  maxPerDay: number;
};

const ALERT_LEVELS = [
  {
    value: "all",
    title: "Critical and high priority",
    tag: "P0 + P1",
    hint: "News that may need a response today, such as stories about the Archdiocese, its leaders or its partners.",
  },
  { value: "p0", title: "Critical only", tag: "P0", hint: "Only the most serious developments, such as an emergency or a major announcement." },
  { value: "none", title: "No alert emails", tag: "Off", hint: "Priority stories still appear on the Overview and in your brief." },
] as const;

function PolicyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">{children}</p>;
}

function SectionHeader({ icon, title, description, help, control }: { icon: React.ReactNode; title: string; description: string; help?: React.ReactNode; control?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 border-b border-line px-5 py-4">
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-maroon-50 text-maroon-700" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          {help}
        </div>
        <p className="mt-0.5 text-[13px] text-muted">{description}</p>
      </div>
      {control}
    </div>
  );
}

function SwitchRow({ id, name, label, hint, checked, onChange }: { id: string; name: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="block text-[13px] text-muted">{hint}</span>
      </label>
      <Switch id={id} name={name} checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

function TopicChecklist({ name, selected, onToggle, idPrefix }: { name: string; selected: Set<string>; onToggle: (t: NewsTopic) => void; idPrefix: string }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {NEWS_TOPICS.map((t) => (
        <label
          key={t}
          htmlFor={`${idPrefix}-${t}`}
          className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-line px-3 py-2.5 transition-colors hover:border-maroon-200 has-[:checked]:border-maroon-200 has-[:checked]:bg-maroon-50/60 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt-700"
        >
          <input
            id={`${idPrefix}-${t}`}
            type="checkbox"
            name={name}
            value={t}
            checked={selected.has(t)}
            onChange={() => onToggle(t)}
            className="mt-0.5 size-4 shrink-0 accent-maroon-700 focus-visible:outline-none"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-ink">{TOPIC_LABELS[t]}</span>
            <span className="block text-xs leading-snug text-muted">{TOPIC_HINTS[t]}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

const toggle = <T,>(set: Set<T>, v: T) => {
  const next = new Set(set);
  if (next.has(v)) next.delete(v);
  else next.add(v);
  return next;
};

export function NotificationPreferences({
  initial,
  policy,
  canHandleAccessRequests,
  action,
}: {
  initial: NotificationPrefs;
  policy: NotificationPolicy;
  canHandleAccessRequests: boolean;
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
}) {
  const [briefOn, setBriefOn] = React.useState(initial.notifyDigest);
  const [time, setTime] = React.useState(initial.digestTime ?? "default");
  const [days, setDays] = React.useState(initial.briefWeekdays);
  const [topics, setTopics] = React.useState(() => new Set<string>(initial.briefTopics));
  const [level, setLevel] = React.useState(initial.notifyAlerts);
  const [limitAlerts, setLimitAlerts] = React.useState(initial.alertTopics !== null);
  const [alertTopicsOpen, setAlertTopicsOpen] = React.useState(limitAlerts);
  const [alertTopics, setAlertTopics] = React.useState(() => new Set<string>(initial.alertTopics ?? CATHOLIC_TOPICS));
  const [assignments, setAssignments] = React.useState(initial.notifyAssignments);
  const [accessRequests, setAccessRequests] = React.useState(initial.notifyAccessRequests);

  const clock = formatClock(time === "default" ? policy.defaultTime : time);
  const schedule = days ? `${weekdaysLabel(days)} at ${clock}` : "No days chosen";
  const hours = `${formatClock(policy.alertWindowStart)} to ${formatClock(policy.alertWindowEnd)}`;

  return (
    <SaveBarForm action={action} saveLabel="Save my notifications">
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <Card id="brief" className="scroll-mt-6">
          <SectionHeader
            icon={<Newspaper className="size-4.5" />}
            title="My daily news brief"
            description="One email with the new stories on the topics you choose, at your time (Edmonton)."
            help={<HelpHint topic="personal-brief" label="My news brief" />}
            control={
              <label className="flex shrink-0 items-center gap-2 text-sm font-medium text-ink">
                <span aria-hidden>{briefOn ? "On" : "Off"}</span>
                <span className="sr-only">Email me a daily news brief</span>
                <Switch name="notifyDigest" checked={briefOn} onChange={(e) => setBriefOn(e.target.checked)} />
              </label>
            }
          />
          <div className="space-y-5 px-5 py-5">
            {!policy.digestEnabled ? <PolicyNote>An administrator has paused news briefs for everyone. Your choices are kept for when they resume.</PolicyNote> : null}
            {briefOn ? (
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-paper px-3 py-2 text-sm text-ink" data-testid="brief-summary">
                <span className="font-medium">{schedule}</span>
                <span aria-hidden className="text-subtle">
                  ·
                </span>
                <span className="text-muted">{topicsSummary([...topics])}</span>
              </p>
            ) : (
              <p className="text-sm text-muted" data-testid="brief-summary">
                Your daily brief is off. Turn it on to choose when it arrives and what it covers.
              </p>
            )}

            <div hidden={!briefOn} className="space-y-5">
              <div className="grid gap-5 sm:grid-cols-[12rem_minmax(0,1fr)]">
                <div>
                  <label htmlFor="digestTime" className="mb-1 block text-[13px] font-medium text-ink">
                    Delivery time
                  </label>
                  <Select id="digestTime" name="digestTime" value={time} onChange={(e) => setTime(e.target.value)}>
                    <option value="default">Standard ({formatClock(policy.defaultTime)})</option>
                    {BRIEF_TIMES.map((t) => (
                      <option key={t} value={t}>
                        {formatClock(t)}
                      </option>
                    ))}
                  </Select>
                  <p className="mt-1 text-xs text-muted">Edmonton time</p>
                </div>
                <fieldset>
                  <legend className="mb-1 text-[13px] font-medium text-ink">Delivery days</legend>
                  <div className="flex flex-wrap gap-1.5">
                    {WEEKDAYS.map((d) => (
                      <label
                        key={d.bit}
                        className="cursor-pointer select-none rounded-full border border-line px-3 py-1.5 text-[13px] font-medium text-muted transition-colors hover:border-maroon-200 has-[:checked]:border-maroon-700 has-[:checked]:bg-maroon-700 has-[:checked]:text-white has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt-700"
                      >
                        <input
                          type="checkbox"
                          name="briefDay"
                          value={d.bit}
                          aria-label={d.long}
                          checked={sendsOn(days, d.bit)}
                          onChange={() => setDays((m) => m ^ (1 << d.bit))}
                          className="sr-only"
                        />
                        {d.short}
                      </label>
                    ))}
                  </div>
                  <div className="mt-2 flex gap-3 text-xs">
                    <button type="button" className="text-cobalt-700 hover:underline" onClick={() => setDays(EVERY_DAY)}>
                      Every day
                    </button>
                    <button type="button" className="text-cobalt-700 hover:underline" onClick={() => setDays(MON_TO_FRI)}>
                      Weekdays only
                    </button>
                  </div>
                </fieldset>
              </div>

              <fieldset>
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                  <legend className="text-[13px] font-medium text-ink">What to include</legend>
                  <div className="flex gap-3 text-xs">
                    <button type="button" className="text-cobalt-700 hover:underline" onClick={() => setTopics(new Set(CATHOLIC_TOPICS))}>
                      All Catholic news
                    </button>
                    <button type="button" className="text-cobalt-700 hover:underline" onClick={() => setTopics(new Set(NEWS_TOPICS))}>
                      All monitored news
                    </button>
                  </div>
                </div>
                <TopicChecklist name="briefTopic" idPrefix="brief" selected={topics} onToggle={(t) => setTopics((s) => toggle(s, t))} />
              </fieldset>

              <Link href="/outbox/preview" className="inline-flex items-center gap-1.5 text-sm font-medium text-cobalt-700 hover:underline">
                <Eye className="size-4" aria-hidden /> Preview my brief
              </Link>
            </div>
          </div>
        </Card>

        <div className="space-y-6">
          <Card id="alerts" className="scroll-mt-6">
            <SectionHeader
              icon={<BellRing className="size-4.5" />}
              title="My priority alerts"
              description="A separate email as soon as urgent news is found."
              help={<HelpHint topic="my-alerts" label="My high-priority alerts" />}
            />
            <div className="space-y-4 px-5 py-5">
              {!policy.alertsEnabled ? <PolicyNote>An administrator has paused alerts for everyone. Your choice is kept for when they resume.</PolicyNote> : null}
              <fieldset className="space-y-2">
                <legend className="sr-only">Alerts I receive</legend>
                {ALERT_LEVELS.map((o) => (
                  <label
                    key={o.value}
                    className="flex cursor-pointer items-start gap-3 rounded-lg border border-line px-3 py-3 transition-colors hover:border-maroon-200 has-[:checked]:border-maroon-700 has-[:checked]:bg-maroon-50/60 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt-700"
                  >
                    <input
                      type="radio"
                      name="notifyAlerts"
                      value={o.value}
                      checked={level === o.value}
                      onChange={() => setLevel(o.value)}
                      className="mt-0.5 size-4 shrink-0 accent-maroon-700 focus-visible:outline-none"
                    />
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
                        {o.title}
                        <Badge className="border-line bg-paper text-muted">{o.tag}</Badge>
                      </span>
                      <span className="block text-[13px] leading-snug text-muted">{o.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>

              <details
                className="group rounded-lg border border-line"
                open={alertTopicsOpen}
                onToggle={(e) => setAlertTopicsOpen(e.currentTarget.open)}
                hidden={level !== "all"}
              >
                <summary className="cursor-pointer list-none px-3 py-2.5 text-sm font-medium text-ink marker:hidden">
                  <span className="text-cobalt-700 group-open:text-ink">Only some topics (optional)</span>
                </summary>
                <div className="space-y-3 border-t border-line px-3 py-3">
                  <SwitchRow
                    id="alertTopicsLimit"
                    name="alertTopicsLimit"
                    label="Limit high-priority alerts to these topics"
                    hint="Critical (P0) alerts always reach you, whatever the topic."
                    checked={limitAlerts}
                    onChange={setLimitAlerts}
                  />
                  <div hidden={!limitAlerts}>
                    <TopicChecklist name="alertTopic" idPrefix="alert" selected={alertTopics} onToggle={(t) => setAlertTopics((s) => toggle(s, t))} />
                  </div>
                </div>
              </details>

              <p className="text-xs leading-relaxed text-muted">
                Sent {hours}
                {policy.p0AnyTime ? "; critical alerts at any time" : ""}. At most {policy.maxPerHour} an hour and {policy.maxPerDay} a day; anything
                more waits for your next brief.
              </p>
            </div>
          </Card>

          <Card id="other" className="scroll-mt-6">
            <SectionHeader icon={<Mailbox className="size-4.5" />} title="Other notifications" description="Emails about your own work." />
            <div className="divide-y divide-line px-5 py-1">
              <SwitchRow
                id="notifyAssignments"
                name="notifyAssignments"
                label="Follow-ups assigned to me"
                hint="When a colleague assigns you a story, with its due date and note."
                checked={assignments}
                onChange={setAssignments}
              />
              {canHandleAccessRequests ? (
                <SwitchRow
                  id="notifyAccessRequests"
                  name="notifyAccessRequests"
                  label="Access requests"
                  hint="When someone asks to join. Requests always appear in Team management too."
                  checked={accessRequests}
                  onChange={setAccessRequests}
                />
              ) : null}
              <div className="flex items-start justify-between gap-4 py-3">
                <div className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
                    <ShieldCheck className="size-4 text-emerald-700" aria-hidden /> Security notices
                  </span>
                  <span className="block text-[13px] text-muted">Password changes and reset links. Always sent, to keep your account safe.</span>
                </div>
                <Badge className="mt-0.5 border-line bg-paper text-muted">
                  <Lock className="size-3" aria-hidden /> Always on
                </Badge>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </SaveBarForm>
  );
}
