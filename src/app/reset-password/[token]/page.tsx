import { CircleAlert, Clock, KeyRound, MailCheck } from "lucide-react";
import type { Metadata } from "next";
import { resetPasswordAction } from "@/actions/auth";
import { AuthProblem, AuthShell } from "@/components/auth-shell";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Field, Input } from "@/components/ui/primitives";
import { productionAccess } from "@/lib/auth/access";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { inspectPasswordReset } from "@/lib/auth/password-reset";
import { formatDateTime } from "@/lib/time";

// The token is in the address: never pass it on to other sites.
export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };
export const dynamic = "force-dynamic";
/** The security notice is sent after responding. */
export const maxDuration = 60;

const NEW_LINK = { href: "/forgot-password", label: "Request a new link", primary: true };

export default async function ResetPasswordPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!productionAccess().enabled) {
    return (
      <AuthShell help="reset-password" heading="Choose a new password">
        <AuthProblem icon={<CircleAlert className="size-5" />} title="Password reset isn't available yet">
          It opens once email delivery has been verified. Please try your link again later.
        </AuthProblem>
      </AuthShell>
    );
  }
  const r = await inspectPasswordReset(token);

  if (r.state === "invalid") {
    return (
      <AuthShell help="reset-password" heading="Choose a new password">
        <AuthProblem icon={<CircleAlert className="size-5" />} title="This reset link isn't valid" action={NEW_LINK}>
          It may have been copied incompletely. Open the link straight from your email, or request a new one.
        </AuthProblem>
      </AuthShell>
    );
  }
  if (r.state === "used") {
    return (
      <AuthShell help="reset-password" heading="This link has already been used">
        <AuthProblem
          icon={<KeyRound className="size-5" />}
          title="Your password was already changed with this link"
          action={{ href: "/login", label: "Go to sign-in", primary: true }}
        >
          Sign in with <strong className="text-ink">{r.email}</strong> and your new password. Each link works once; if you need to change it
          again, request a new link.
        </AuthProblem>
      </AuthShell>
    );
  }
  if (r.state === "expired") {
    return (
      <AuthShell help="reset-password" heading="This link has expired">
        <AuthProblem icon={<Clock className="size-5" />} title={`It expired ${formatDateTime(r.expiresAt)}`} action={NEW_LINK}>
          For security, reset links work for 60 minutes. Request a new one; your password hasn&apos;t changed.
        </AuthProblem>
      </AuthShell>
    );
  }
  if (r.state === "replaced") {
    return (
      <AuthShell help="reset-password" heading="A newer link was sent">
        <AuthProblem
          icon={<MailCheck className="size-5" />}
          title="Please use the most recent email"
          action={{ href: "/login", label: "Go to the sign-in page" }}
        >
          A newer reset link was sent to <strong className="text-ink">{r.email}</strong>, which replaced this one. Open the link in the latest
          email.
        </AuthProblem>
      </AuthShell>
    );
  }

  return (
    <AuthShell help="reset-password" heading="Choose a new password" intro="You'll be signed out everywhere, then you can sign in with it.">
      <ActionForm action={resetPasswordAction} className="space-y-4">
        <dl className="space-y-1.5 rounded-md border border-line bg-paper px-3 py-2.5 text-sm">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">Account</dt>
            <dd className="font-medium text-ink">{r.email}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">Link expires</dt>
            <dd className="text-ink">{formatDateTime(r.expiresAt)}</dd>
          </div>
        </dl>
        <input type="hidden" name="token" value={token} />
        {/* Lets password managers save the new password against the right account. */}
        <input type="email" name="username" value={r.email} autoComplete="username" readOnly hidden />
        <Field label="New password" htmlFor="password" hint={`At least ${MIN_PASSWORD_LENGTH} characters. A short sentence is easy to remember.`}>
          <Input id="password" name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} maxLength={200} autoComplete="new-password" />
        </Field>
        <Field label="Confirm new password" htmlFor="confirm">
          <Input id="confirm" name="confirm" type="password" required minLength={MIN_PASSWORD_LENGTH} maxLength={200} autoComplete="new-password" />
        </Field>
        <SubmitButton className="w-full" pendingText="Saving your new password…">
          Save new password
        </SubmitButton>
      </ActionForm>
    </AuthShell>
  );
}
