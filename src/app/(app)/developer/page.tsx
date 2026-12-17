import { and, eq, ne } from "drizzle-orm";
import { Eye, Megaphone, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { grantDeveloperAction, revokeDeveloperAction, viewAsAction } from "@/actions/developer";
import { ActionForm, ConfirmSubmit, SubmitButton } from "@/components/forms";
import { PageHeader } from "@/components/page-header";
import { Badge, Button, Card, CardHeader, Field, Input, Select } from "@/components/ui/primitives";
import { announcementHistory } from "@/lib/announcements";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/lib/auth/permissions";
import { requireDeveloperPage } from "@/lib/auth/session";
import { first, getDb } from "@/lib/db/client";
import { ROLES, users } from "@/lib/db/schema";
import { isPrimaryDeveloper, listDevelopers } from "@/lib/developer";
import { APP_VERSION } from "@/lib/releases";
import { formatDateTime } from "@/lib/time";

export const metadata: Metadata = { title: "Developer tools" };

export default async function DeveloperPage() {
  const user = await requireDeveloperPage();
  const db = getDb();
  const [developers, candidates, me, recent] = await Promise.all([
    listDevelopers(db),
    db
      .select({ id: users.id, name: users.name, email: users.email, role: users.role })
      .from(users)
      .where(and(eq(users.status, "active"), eq(users.isDeveloper, false), ne(users.id, user.id)))
      .orderBy(users.name),
    first(db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, user.id))),
    announcementHistory(db, 1),
  ]);

  return (
    <>
      <PageHeader title="Developer tools" description="Only developers can see this page. Everything here is recorded in the audit log." />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Eye className="size-4 text-maroon-700" aria-hidden /> View as another role
              </span>
            }
            description="See and use News Desk exactly as someone with that role would: the same menus, pages and permissions."
          />
          <div className="space-y-3 px-5 py-4">
            {ROLES.map((r) => (
              <form key={r} action={viewAsAction} className="flex items-start justify-between gap-4 rounded-md border border-line px-4 py-3">
                <input type="hidden" name="role" value={r} />
                <div className="min-w-0 text-sm">
                  <div className="font-medium text-ink">{ROLE_LABELS[r]}</div>
                  <div className="text-xs text-muted">{ROLE_DESCRIPTIONS[r]}</div>
                </div>
                <SubmitButton size="sm" variant={user.viewingAs === r ? "default" : "outline"} aria-label={`View as ${ROLE_LABELS[r]}`}>
                  {user.viewingAs === r ? "Viewing" : "View as"}
                </SubmitButton>
              </form>
            ))}
            {user.viewingAs ? (
              <form action={viewAsAction}>
                <SubmitButton size="sm">Return to my own view</SubmitButton>
              </form>
            ) : null}
            <p className="text-xs text-muted">
              Your account doesn&apos;t change, and anything you do while viewing is recorded as you. A banner at the top of every page takes
              you back. Signing out also ends it.
            </p>
          </div>
        </Card>

        <Card>
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <Megaphone className="size-4 text-maroon-700" aria-hidden /> Announcements
              </span>
            }
            description="Email an update to staff, such as a new release or a request for testers. Each person gets their own copy."
          />
          <div className="space-y-3 px-5 py-4 text-sm">
            {recent[0] ? (
              <p className="text-muted">
                Last sent: <span className="text-ink">{recent[0].subject}</span>, to {recent[0].recipientCount}{" "}
                {recent[0].recipientCount === 1 ? "person" : "people"} on {formatDateTime(recent[0].sentAt)}.
              </p>
            ) : (
              <p className="text-muted">Nothing sent yet.</p>
            )}
            <Button asChild size="sm">
              <Link href="/developer/announcements">Write an announcement</Link>
            </Button>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            title={
              <span className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-maroon-700" aria-hidden /> Developer access
              </span>
            }
            description="Developers are administrators who also have these tools. Other administrators can't demote, disable or delete them."
          />
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-xs text-subtle">
                <tr>
                  <th className="px-5 py-2 font-medium">Developer</th>
                  <th className="px-3 py-2 font-medium">Last sign-in</th>
                  <th className="px-5 py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line" data-testid="developers">
                {developers.map((d) => (
                  <tr key={d.id}>
                    <td className="px-5 py-2.5">
                      <div className="font-medium text-ink">
                        {d.name || d.email}
                        {d.id === user.id ? <span className="ml-1 text-xs font-normal text-muted">(you)</span> : null}
                        {isPrimaryDeveloper(d.email) ? <Badge className="ml-2 border-gold-300 bg-gold-100 text-gold-800">Primary</Badge> : null}
                        {d.status !== "active" ? <Badge className="ml-2 capitalize">{d.status}</Badge> : null}
                      </div>
                      <div className="text-xs text-muted">{d.email}</div>
                    </td>
                    <td className="px-3 py-2.5 text-muted">{formatDateTime(d.lastLoginAt)}</td>
                    <td className="px-5 py-2.5 text-right">
                      {d.id !== user.id && !isPrimaryDeveloper(d.email) ? (
                        <ActionForm action={revokeDeveloperAction} className="inline-block text-left">
                          <input type="hidden" name="userId" value={d.id} />
                          <ConfirmSubmit label="Remove developer access" confirmLabel="Confirm remove" pendingText="Removing…" />
                        </ActionForm>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ActionForm action={grantDeveloperAction} resetOnSuccess className="border-t border-line px-5 py-4">
            <h3 className="text-sm font-semibold text-ink">Give someone developer access</h3>
            <p className="mt-1 max-w-3xl text-xs text-muted">
              For a successor or a second developer. They become an administrator, get these tools, and are emailed a security notice. Only
              people who have signed up can be chosen.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
              <Field label="Person" htmlFor="dev-user">
                <Select id="dev-user" name="userId" required defaultValue="">
                  <option value="" disabled>
                    Choose a person…
                  </option>
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name || c.email} ({c.email}, {ROLE_LABELS[c.role]})
                    </option>
                  ))}
                </Select>
              </Field>
              {me?.passwordHash ? (
                <Field label="Your password" htmlFor="dev-password" hint="To confirm it's you.">
                  <Input id="dev-password" name="password" type="password" required autoComplete="current-password" maxLength={200} />
                </Field>
              ) : (
                <p className="text-xs text-muted">Development account: no password needed.</p>
              )}
              <SubmitButton pendingText="Giving access…">Give developer access</SubmitButton>
            </div>
          </ActionForm>
        </Card>

        <Card>
          <CardHeader title="Handing over to a successor" />
          <ol className="list-decimal space-y-2 px-5 py-4 pl-10 text-sm text-ink">
            <li>Invite your successor from Team management, and wait for them to sign up.</li>
            <li>Give them developer access above.</li>
            <li>
              In Vercel, change <code className="rounded bg-paper px-1 text-xs">DEVELOPER_NAME</code> and{" "}
              <code className="rounded bg-paper px-1 text-xs">DEVELOPER_EMAIL</code> to theirs and redeploy. They become the primary developer, the
              Help &amp; support contact and the recipient of feature requests.
            </li>
            <li>Once that&apos;s live, they can remove your developer access. You stay an administrator until someone changes or deletes your account.</li>
          </ol>
        </Card>

        <Card>
          <CardHeader title="Version" />
          <div className="space-y-2 px-5 py-4 text-sm">
            <p>
              This is version <span className="font-mono font-semibold text-maroon-800">{APP_VERSION}</span>.{" "}
              <Link href="/about" className="text-cobalt-700 underline-offset-2 hover:underline">
                Release history
              </Link>
            </p>
            <p className="text-xs text-muted">
              For each release, raise <code className="rounded bg-paper px-1">version</code> in package.json and add an entry to{" "}
              <code className="rounded bg-paper px-1">src/lib/releases.ts</code>. The tests fail if they disagree.
            </p>
          </div>
        </Card>
      </div>
    </>
  );
}
