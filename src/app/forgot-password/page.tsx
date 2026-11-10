import { CircleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requestPasswordResetAction } from "@/actions/auth";
import { AuthProblem, AuthShell } from "@/components/auth-shell";
import { ActionForm, SubmitButton } from "@/components/forms";
import { Field, Input } from "@/components/ui/primitives";
import { productionAccess } from "@/lib/auth/access";
import { getCurrentUser } from "@/lib/auth/session";
import { env } from "@/lib/env";

export const metadata: Metadata = { title: "Forgot your password?" };
export const dynamic = "force-dynamic";
/** The reset email is sent after responding. */
export const maxDuration = 60;

export default async function ForgotPasswordPage() {
  if (await getCurrentUser()) redirect("/account#password");
  const domain = env().ALLOWED_EMAIL_DOMAIN;
  if (!productionAccess().enabled) {
    return (
      <AuthShell help="forgot-password" heading="Forgot your password?">
        <AuthProblem icon={<CircleAlert className="size-5" />} title="Password reset isn't available yet">
          It opens once email delivery has been verified. Until then, ask a News Desk administrator for help.
        </AuthProblem>
      </AuthShell>
    );
  }
  return (
    <AuthShell help="forgot-password" heading="Forgot your password?" intro="We'll email you a link to choose a new one.">
      <ActionForm action={requestPasswordResetAction} resetOnSuccess className="space-y-4">
        {/* Honeypot for bots; hidden from people and assistive technology. */}
        <div aria-hidden className="absolute -left-[9999px]">
          <label>
            Website <input name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        <Field label="Work email" htmlFor="email" hint="The address you sign in with. The link is sent only to that address.">
          <Input id="email" name="email" type="email" required autoComplete="username" placeholder={`name@${domain}`} maxLength={200} />
        </Field>
        <SubmitButton className="w-full" pendingText="Sending…">
          Email me a reset link
        </SubmitButton>
      </ActionForm>
      <p className="mt-5 border-t border-line pt-4 text-center text-sm text-muted">
        Remembered it?{" "}
        <Link href="/login" className="font-medium text-cobalt-700 hover:underline">
          Back to sign-in
        </Link>
      </p>
    </AuthShell>
  );
}
