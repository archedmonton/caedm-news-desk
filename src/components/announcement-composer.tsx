"use client";

import { Eye, FlaskConical, Send } from "lucide-react";
import * as React from "react";
import { FormMessage, PendingProvider, SubmitButton, useActionSubmit, type ActionState } from "@/components/forms";
import { Badge, Button, Card, CardHeader, Checkbox, Field, Input, Textarea } from "@/components/ui/primitives";
import type { AnnouncementTemplate } from "@/lib/announcements";
import { cn } from "@/lib/utils";

type Fields = { subject: string; heading: string; body: string; buttonLabel: string; buttonUrl: string; signOff: string };
type Person = { id: number; name: string; email: string; status: "invited" | "active" | "disabled" };
type Audience = "active" | "invited" | "everyone" | "selected";

const AUDIENCES: { value: Audience; label: string }[] = [
  { value: "active", label: "Everyone signed up" },
  { value: "invited", label: "Invited, not signed up yet" },
  { value: "everyone", label: "Everyone signed up or invited" },
  { value: "selected", label: "People I choose" },
];

export function AnnouncementComposer({
  action,
  templates,
  initial,
  signOff,
  people,
  sender,
}: {
  action: (p: ActionState, fd: FormData) => Promise<ActionState>;
  templates: AnnouncementTemplate[];
  initial: Fields | null;
  signOff: string;
  people: Person[];
  sender: { from: string; replyTo: string; live: boolean; reason: string };
}) {
  const fromTemplate = (t: AnnouncementTemplate): Fields => ({
    subject: t.content.subject,
    heading: t.content.heading,
    body: t.content.body,
    buttonLabel: t.content.buttonLabel ?? "",
    buttonUrl: t.content.buttonUrl ?? "",
    signOff,
  });
  const [fields, setFields] = React.useState<Fields>(initial ?? fromTemplate(templates[0]));
  const [audience, setAudience] = React.useState<Audience>("active");
  const [chosen, setChosen] = React.useState<Set<number>>(new Set());
  const [preview, setPreview] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const { state, pending, onSubmit } = useActionSubmit(action, {
    onResult: (r) => {
      if (r?.preview) setPreview(r.preview);
      setConfirming(false);
    },
  });

  const recipients = people.filter((p) =>
    audience === "selected" ? chosen.has(p.id) : audience === "everyone" ? true : p.status === audience,
  ).length;
  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setFields((f) => ({ ...f, [k]: e.target.value }));
    setConfirming(false);
  };
  const toggle = (id: number) =>
    setChosen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <form onSubmit={onSubmit} aria-busy={pending} className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <PendingProvider value={pending}>
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Message" />
            <div className="space-y-4 px-5 py-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted">Start from:</span>
                {templates.map((t) => (
                  <Button
                    key={t.key}
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setFields(fromTemplate(t));
                      setPreview(null);
                      setConfirming(false);
                    }}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>
              <Field label="Subject" htmlFor="subject" hint="What people see in their inbox.">
                <Input id="subject" name="subject" value={fields.subject} onChange={set("subject")} required maxLength={150} />
              </Field>
              <Field label="Heading" htmlFor="heading" hint="The title at the top of the email.">
                <Input id="heading" name="heading" value={fields.heading} onChange={set("heading")} required maxLength={150} />
              </Field>
              <Field label="Message" htmlFor="body" hint="Each person is greeted by their first name above this.">
                <Textarea id="body" name="body" value={fields.body} onChange={set("body")} required rows={16} className="font-mono text-[13px]" />
              </Field>
              <details className="rounded-md border border-line bg-paper px-3 py-2 text-xs text-muted">
                <summary className="cursor-pointer font-medium text-ink">Formatting</summary>
                <ul className="mt-2 space-y-1">
                  <li>A blank line starts a new paragraph.</li>
                  <li>
                    <code>## Heading</code> starts a section; <code>- item</code> makes a bullet and <code>1. step</code> a numbered step.
                  </li>
                  <li>
                    <code>**bold**</code>, <code>[link text](https://…)</code>, and <code>{"{P0}"}</code> to <code>{"{P3}"}</code> for priority labels.
                  </li>
                </ul>
              </details>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Button label (optional)" htmlFor="buttonLabel">
                  <Input id="buttonLabel" name="buttonLabel" value={fields.buttonLabel} onChange={set("buttonLabel")} maxLength={40} />
                </Field>
                <Field label="Button link" htmlFor="buttonUrl">
                  <Input id="buttonUrl" name="buttonUrl" type="url" value={fields.buttonUrl} onChange={set("buttonUrl")} maxLength={500} placeholder="https://" />
                </Field>
              </div>
              <Field label="Sign-off" htmlFor="signOff">
                <Textarea id="signOff" name="signOff" value={fields.signOff} onChange={set("signOff")} required rows={2} maxLength={300} />
              </Field>
            </div>
          </Card>

          <Card>
            <CardHeader title="Recipients" description="Disabled accounts never receive announcements." />
            <fieldset className="space-y-2 px-5 py-4">
              <legend className="sr-only">Who receives it</legend>
              <input type="hidden" name="audience" value={audience} />
              {AUDIENCES.map((a) => {
                const n = a.value === "selected" ? chosen.size : people.filter((p) => a.value === "everyone" || p.status === a.value).length;
                return (
                  <label key={a.value} className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="radio"
                      name="audienceChoice"
                      checked={audience === a.value}
                      onChange={() => {
                        setAudience(a.value);
                        setConfirming(false);
                      }}
                      className="accent-maroon-700"
                    />
                    {a.label} <span className="text-xs text-muted">({n})</span>
                  </label>
                );
              })}
              {audience === "selected" ? (
                <div className="mt-2 max-h-64 space-y-1 overflow-y-auto rounded-md border border-line p-2" data-testid="recipient-list">
                  {people.map((p) => (
                    <label key={p.id} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-paper">
                      <Checkbox name="recipient" value={p.id} checked={chosen.has(p.id)} onChange={() => toggle(p.id)} />
                      <span className="min-w-0 flex-1 truncate">
                        {p.name || p.email} <span className="text-xs text-muted">{p.email}</span>
                      </span>
                      {p.status === "invited" ? <Badge>Invited</Badge> : null}
                    </label>
                  ))}
                </div>
              ) : null}
            </fieldset>
          </Card>
        </div>

        <div className="min-w-0 space-y-6 xl:sticky xl:top-6">
          <Card>
            <CardHeader title="Preview and send" />
            <div className="space-y-4 px-5 py-4">
              <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-subtle">From</dt>
                <dd className="text-ink">{sender.from}</dd>
                <dt className="text-subtle">Replies go to</dt>
                <dd className="text-ink">{sender.replyTo} (you)</dd>
                <dt className="text-subtle">Email</dt>
                <dd className={cn(sender.live ? "text-emerald-800" : "text-amber-800")}>{sender.live ? "Live: real emails are sent." : sender.reason}</dd>
              </dl>
              <div className="flex flex-wrap items-center gap-2">
                <SubmitButton name="intent" value="preview" variant="outline" size="sm" pendingText="Working…">
                  <Eye /> Preview
                </SubmitButton>
                <SubmitButton name="intent" value="test" variant="outline" size="sm" pendingText="Working…">
                  <FlaskConical /> Send a test to me
                </SubmitButton>
                {confirming ? (
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <input type="hidden" name="expectedCount" value={recipients} />
                    <SubmitButton name="intent" value="send" size="sm" pendingText="Sending…">
                      <Send /> Confirm: send to {recipients} {recipients === 1 ? "person" : "people"}
                    </SubmitButton>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>
                      Cancel
                    </Button>
                  </span>
                ) : (
                  <Button type="button" size="sm" disabled={!recipients || pending} onClick={() => setConfirming(true)}>
                    <Send /> Send to {recipients} {recipients === 1 ? "person" : "people"}…
                  </Button>
                )}
              </div>
              {confirming ? (
                <p className="text-xs text-amber-900">
                  Each person gets their own email straight away. This can&apos;t be undone. Sent a test to yourself first?
                </p>
              ) : null}
              <FormMessage state={state?.preview ? null : state} />
              {preview ? (
                <iframe
                  title="Email preview"
                  srcDoc={preview}
                  sandbox=""
                  className="h-[640px] w-full rounded-md border border-line bg-white"
                  data-testid="announcement-preview"
                />
              ) : (
                <p className="rounded-md border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
                  Choose <strong>Preview</strong> to see the email as staff will, greeted with your own name.
                </p>
              )}
            </div>
          </Card>
        </div>
      </PendingProvider>
    </form>
  );
}
