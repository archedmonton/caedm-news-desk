import { eq } from "drizzle-orm";
import { BadgeCheck, Mail, Send, SlidersHorizontal } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { sendBriefNowAction } from "@/actions/notifications";
import { updateNotificationsAction } from "@/actions/requests";
import { ActionForm, SubmitButton } from "@/components/forms";
import { HelpHint } from "@/components/help";
import { NotificationPreferences } from "@/components/notification-preferences";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/primitives";
import { can } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { first, getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { liveEmailStatus } from "@/lib/notify/transport";
import { getSettings } from "@/lib/settings";

export const metadata: Metadata = { title: "Notifications & alerts" };

export default async function NotificationsPage() {
  const session = await requireUser("manage_own_account");
  const me = (await first(getDb().select().from(users).where(eq(users.id, session.id))))!;
  const s = await getSettings();
  const mail = liveEmailStatus();

  return (
    <>
      <PageHeader title="Notifications & alerts" description="Choose the News Desk emails you want. Your choices affect only you." />

      <Card className="mb-6">
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-maroon-50 text-maroon-700">
              <Mail className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] text-muted">Notifications are delivered to your registered work email</div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate font-semibold text-ink" data-testid="my-recipient">
                  {me.email}
                </span>
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800">
                  <BadgeCheck className="size-3.5" aria-hidden /> Verified sign-in address
                </span>
              </div>
            </div>
          </div>
          <ActionForm action={sendBriefNowAction} className="sm:text-right">
            <span className="inline-flex items-center gap-1">
              <SubmitButton variant="outline" pendingText="Sending…">
                <Send /> Send me a brief now
              </SubmitButton>
              <HelpHint topic="send-now" label="Send me a brief now" />
            </span>
          </ActionForm>
        </div>
        {!mail.live ? (
          <p className="border-t border-line bg-cobalt-50 px-5 py-2.5 text-xs text-cobalt-800">
            Email delivery is currently simulated. Your choices are saved and apply as soon as IT enables live email; until then, messages appear
            in the Email outbox.
          </p>
        ) : null}
      </Card>

      <NotificationPreferences
        action={updateNotificationsAction}
        canHandleAccessRequests={can(session.role, "manage_staff")}
        initial={{
          notifyDigest: me.notifyDigest,
          digestTime: me.digestTime,
          briefWeekdays: me.briefWeekdays,
          briefTopics: me.briefTopics,
          notifyAlerts: me.notifyAlerts,
          alertTopics: me.alertTopics,
          notifyAssignments: me.notifyAssignments,
          notifyAccessRequests: me.notifyAccessRequests,
        }}
        policy={{
          digestEnabled: s.digestEnabled,
          defaultTime: s.digestTime,
          alertsEnabled: s.alertsEnabled,
          alertWindowStart: s.alertWindowStart,
          alertWindowEnd: s.alertWindowEnd,
          p0AnyTime: s.alertP0BypassWindow,
          maxPerHour: s.alertMaxPerHour,
          maxPerDay: s.alertMaxPerDay,
        }}
      />

      {can(session.role, "manage_settings") ? (
        <p className="mt-6 flex items-center gap-2 text-sm text-muted">
          <SlidersHorizontal className="size-4" aria-hidden />
          Rules that apply to everyone, such as alert hours and limits, are in{" "}
          <Link href="/settings#notification-policies" className="font-medium text-cobalt-700 hover:underline">
            Settings → Notification policies
          </Link>
          .
        </p>
      ) : null}
    </>
  );
}
