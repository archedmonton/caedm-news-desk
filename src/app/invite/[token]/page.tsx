import { CircleAlert, Clock, MailCheck, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { acceptInviteAction } from "@/actions/auth";
import { AuthProblem as Problem, AuthShell } from "@/components/auth-shell";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Field, Input } from "@/components/ui/primitives";
import { productionAccess } from "@/lib/auth/access";
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@/lib/auth/permissions";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { inspectInvitation } from "@/lib/auth/users";
import { formatDateTime } from "@/lib/time";

export const metadata: Metadata = { title: "Accept invitation", referrer: "no-referrer" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!productionAccess().enabled) {
    return (
      <AuthShell help="invite" heading="Join the News Desk">
        <Problem icon={<CircleAlert className="size-5" />} title="Account setup isn't available yet">
          Sign-up opens once email delivery has been verified. Please try your link again later.
        </Problem>
      </AuthShell>
    );
  }
  const r = await inspectInvitation(token);

  if (r.state === "invalid") {
    return (
      <AuthShell help="invite" heading="Join the News Desk">
        <Problem icon={<CircleAlert className="size-5" />} title="This invitation link isn't valid">
          It may have been copied incompletely. Open the link straight from your invitation email, or ask a News Desk administrator for a new
          invitation.
        </Problem>
      </AuthShell>
    );
  }
  const inv = r.invitation;
  if (r.state === "used" || (r.state !== "valid" && r.accountActive)) {
    return (
      <AuthShell help="invite" heading="You're already set up">
        <Problem
          icon={<ShieldCheck className="size-5" />}
          title="This invitation has already been accepted"
          action={{ href: "/login", label: "Go to sign-in", primary: true }}
        >
          Sign in with <strong className="text-ink">{inv.email}</strong> and the password you created. Forgotten it?{" "}
          <Link href="/forgot-password" className="text-cobalt-700 underline">
            Reset your password
          </Link>
          .
        </Problem>
      </AuthShell>
    );
  }
  if (r.state === "expired") {
    return (
      <AuthShell help="invite" heading="This invitation has expired">
        <Problem icon={<Clock className="size-5" />} title={`It expired ${formatDateTime(inv.expiresAt)}`}>
          For security, invitation links work for 72 hours. Ask a News Desk administrator to send a new invitation to{" "}
          <strong className="text-ink">{inv.email}</strong>.
        </Problem>
      </AuthShell>
    );
  }
  if (r.state === "replaced") {
    return (
      <AuthShell help="invite" heading="A newer invitation was sent">
        <Problem icon={<MailCheck className="size-5" />} title="Please use the most recent invitation email">
          An administrator sent a new invitation to <strong className="text-ink">{inv.email}</strong>, which replaced this one. Open the link in
          the latest email.
        </Problem>
      </AuthShell>
    );
  }

  const firstName = r.name.trim().split(/\s+/)[0];
  return (
    <AuthShell help="invite" heading={firstName ? `Welcome, ${firstName}` : "Join the News Desk"} intro="Accept your invitation by creating your password.">
      <ActionForm action={acceptInviteAction} className="space-y-4">
        <dl className="space-y-1.5 rounded-md border border-line bg-paper px-3 py-2.5 text-sm">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">Sign-in email</dt>
            <dd className="font-medium text-ink">{inv.email}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">Role</dt>
            <dd className="text-ink">
              <span className="font-medium">{ROLE_LABELS[inv.role]}</span>
              <span className="text-muted">. {ROLE_DESCRIPTIONS[inv.role]}</span>
            </dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">Link expires</dt>
            <dd className="text-ink">{formatDateTime(inv.expiresAt)}</dd>
          </div>
        </dl>
        <input type="hidden" name="token" value={token} />
        <Field label="Your name" htmlFor="name">
          <Input id="name" name="name" required maxLength={100} autoComplete="name" defaultValue={r.name} />
        </Field>
        <Field label="Create a password" htmlFor="password" hint={`At least ${MIN_PASSWORD_LENGTH} characters. A short sentence is easy to remember.`}>
          <Input id="password" name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" />
        </Field>
        <Field label="Confirm password" htmlFor="confirm">
          <Input id="confirm" name="confirm" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" />
        </Field>
        <SubmitButton className="w-full" pendingText="Setting up your account…">
          Accept invitation and sign in
        </SubmitButton>
      </ActionForm>
    </AuthShell>
  );
}
