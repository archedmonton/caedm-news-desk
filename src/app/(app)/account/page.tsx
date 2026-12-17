import { eq } from "drizzle-orm";
import { BadgeCheck, Bell, Check, KeyRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { removeAvatarAction, uploadAvatarAction } from "@/actions/account";
import { changePasswordAction } from "@/actions/auth";
import { updateProfileAction } from "@/actions/requests";
import { AvatarEditor } from "@/components/avatar-editor";
import { ActionForm, SubmitButton } from "@/components/forms";
import { HelpHint } from "@/components/help";
import { PageHeader } from "@/components/page-header";
import { Button, Card, CardHeader, Field, Input } from "@/components/ui/primitives";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { can, ROLE_DESCRIPTIONS, ROLE_LABELS, type Permission } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { MAX_NAME_LENGTH } from "@/lib/auth/users";
import { first, getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { profilePhotosEnabled } from "@/lib/env";
import { briefScheduleLabel } from "@/lib/notify/brief-schedule";
import { topicsSummary } from "@/lib/notify/topics";
import { getSettings } from "@/lib/settings";
import { formatDateTime, formatLongDate } from "@/lib/time";

export const metadata: Metadata = { title: "My account" };

const ALERT_LABEL = { all: "Critical and high priority", p0: "Critical only", none: "Off" } as const;

/** What each role can do, in plain words, from the same permission table the server enforces. */
const CAPABILITIES: [Permission, string][] = [
  ["review_news", "Read and review the news"],
  ["manage_follow_ups", "Assign follow-ups and add notes"],
  ["submit_links", "Submit links for monitoring"],
  ["change_priority", "Change story priorities"],
  ["check_sources", "Check sources and run alert tools"],
  ["manage_sources", "Add and manage sources"],
  ["manage_staff", "Invite staff, change roles and handle access requests"],
  ["manage_settings", "Change settings and notification policies"],
];

export default async function AccountPage() {
  const session = await requireUser("manage_own_account");
  const me = (await first(getDb().select().from(users).where(eq(users.id, session.id))))!;
  const s = await getSettings();

  return (
    <>
      <PageHeader title="My account" description="Your profile, access and password." />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <Card id="profile">
            <CardHeader title="Profile" description="How colleagues see you across News Desk: in follow-ups, notes and Team management." />
            <div className="flex flex-col gap-6 px-5 py-5 sm:flex-row sm:items-start">
              {profilePhotosEnabled() ? (
                <AvatarEditor
                  person={{ id: me.id, name: me.name, email: me.email, avatarVersion: me.avatarVersion }}
                  uploadAction={uploadAvatarAction}
                  removeAction={removeAvatarAction}
                />
              ) : null}
              <div className="min-w-0 flex-1 space-y-4">
                <ActionForm action={updateProfileAction} className="space-y-3">
                  <Field label="Display name" htmlFor="name" hint="Your full name, as colleagues know you.">
                    <Input id="name" name="name" defaultValue={me.name} required maxLength={MAX_NAME_LENGTH} autoComplete="name" />
                  </Field>
                  <SubmitButton size="sm" pendingText="Saving…">
                    Save name
                  </SubmitButton>
                </ActionForm>
                <div>
                  <div className="mb-1 text-[13px] font-medium text-ink">Work email</div>
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-paper px-3 py-2 text-sm">
                    <span className="min-w-0 truncate text-ink">{me.email}</span>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800">
                      <BadgeCheck className="size-3.5" aria-hidden /> Verified
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted">Your sign-in, and where your emails go. Ask an administrator to change it.</p>
                </div>
              </div>
            </div>
          </Card>

          <Card id="password" className="scroll-mt-6">
            <CardHeader
              title="Password"
              description="Changing it signs you out on your other devices and emails you a security notice."
              help={<HelpHint topic="password" label="Your password" />}
            />
            {me.passwordHash ? (
              <ActionForm action={changePasswordAction} resetOnSuccess className="grid gap-4 px-5 py-4 sm:grid-cols-2">
                {/* Lets password managers attach the new password to the right account. */}
                <input type="email" name="username" value={me.email} autoComplete="username" readOnly hidden />
                <Field label="Current password" htmlFor="currentPassword" className="sm:col-span-2 sm:max-w-sm">
                  <Input id="currentPassword" name="currentPassword" type="password" required autoComplete="current-password" maxLength={200} />
                </Field>
                <Field label="New password" htmlFor="newPassword" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}>
                  <Input id="newPassword" name="newPassword" type="password" required minLength={MIN_PASSWORD_LENGTH} maxLength={200} autoComplete="new-password" />
                </Field>
                <Field label="Confirm new password" htmlFor="confirmPassword">
                  <Input
                    id="confirmPassword"
                    name="confirmPassword"
                    type="password"
                    required
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={200}
                    autoComplete="new-password"
                  />
                </Field>
                <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                  <SubmitButton variant="outline" pendingText="Changing…">
                    <KeyRound /> Change password
                  </SubmitButton>
                  <span className="text-xs text-muted">Forgotten it? Sign out and choose Forgot your password? on the sign-in page.</span>
                </div>
              </ActionForm>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">This account has no password. Development accounts sign in with the development shortcut.</p>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Account access" help={<HelpHint topic="roles" label="Roles" />} />
            <dl className="space-y-4 px-5 py-4 text-sm">
              <div>
                <dt className="text-xs text-subtle">Role</dt>
                <dd className="font-medium text-ink">
                  {ROLE_LABELS[session.role]}
                  {session.viewingAs ? " (viewing as)" : me.isDeveloper ? " · Developer" : ""}
                </dd>
                <dd className="text-xs text-muted">{ROLE_DESCRIPTIONS[session.role]}</dd>
              </div>
              <div>
                <dt className="mb-1 text-xs text-subtle">You can</dt>
                <dd>
                  <ul className="space-y-1">
                    {CAPABILITIES.filter(([p]) => can(session.role, p)).map(([p, label]) => (
                      <li key={p} className="flex items-start gap-1.5 text-[13px] text-ink">
                        <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-700" aria-hidden /> {label}
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <dt className="text-xs text-subtle">Last sign-in</dt>
                  <dd className="text-[13px] text-ink">{formatDateTime(me.lastLoginAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-subtle">Member since</dt>
                  <dd className="text-[13px] text-ink">{formatLongDate(me.createdAt)}</dd>
                </div>
              </div>
              <p className="text-xs text-muted">Only administrators can add people or change roles.</p>
            </dl>
          </Card>

          <Card>
            <CardHeader title="Notifications" />
            <dl className="space-y-2 px-5 py-4 text-sm" data-testid="account-notifications">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">News brief</dt>
                <dd className="text-right text-ink">{me.notifyDigest ? briefScheduleLabel(me, s.digestTime) : "Off"}</dd>
              </div>
              {me.notifyDigest ? (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Covers</dt>
                  <dd className="text-right text-ink">{topicsSummary(me.briefTopics)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Priority alerts</dt>
                <dd className="text-right text-ink">{ALERT_LABEL[me.notifyAlerts]}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Assigned follow-ups</dt>
                <dd className="text-right text-ink">{me.notifyAssignments ? "On" : "Off"}</dd>
              </div>
            </dl>
            <div className="border-t border-line px-5 py-3">
              <Button asChild variant="outline" size="sm">
                <Link href="/notifications">
                  <Bell /> Notifications &amp; alerts
                </Link>
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
