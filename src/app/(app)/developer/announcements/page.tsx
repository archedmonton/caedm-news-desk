import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { announcementAction } from "@/actions/developer";
import { AnnouncementComposer } from "@/components/announcement-composer";
import { PageHeader } from "@/components/page-header";
import { Card, CardHeader } from "@/components/ui/primitives";
import { announcementHistory, announcementTemplates, audienceChoices, AUDIENCE_LABELS, getAnnouncement } from "@/lib/announcements";
import { requireDeveloperPage } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { liveEmailStatus } from "@/lib/notify/transport";
import { formatDateTime } from "@/lib/time";

export const metadata: Metadata = { title: "Announcements" };

export default async function AnnouncementsPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const user = await requireDeveloperPage();
  const appUrl = env().APP_URL.replace(/\/+$/, "");
  const from = Number((await searchParams).from);
  const [people, history, reused] = await Promise.all([
    audienceChoices(),
    announcementHistory(),
    Number.isInteger(from) && from > 0 ? getAnnouncement(from) : undefined,
  ]);
  const mail = liveEmailStatus();
  const signOff = `${user.name || user.email}\nCAEDM News Desk · Communications`;

  return (
    <>
      <div className="mb-2">
        <Link href="/developer" className="inline-flex items-center gap-1 text-xs text-muted hover:text-maroon-800">
          <ArrowLeft className="size-3.5" aria-hidden /> Developer tools
        </Link>
      </div>
      <PageHeader title="Announcements" description="Write an update for staff, preview it, send yourself a test, then send it." />
      <AnnouncementComposer
        action={announcementAction}
        templates={announcementTemplates(appUrl)}
        initial={
          reused
            ? {
                subject: reused.subject,
                heading: reused.heading,
                body: reused.body,
                buttonLabel: reused.buttonLabel ?? "",
                buttonUrl: reused.buttonUrl ?? "",
                signOff: reused.signOff,
              }
            : null
        }
        signOff={signOff}
        people={people}
        sender={{ from: env().ANNOUNCEMENT_FROM, replyTo: user.email, live: mail.live, reason: mail.reason }}
      />

      <Card className="mt-6">
        <CardHeader title="Sent announcements" description="Each recipient's copy is also in Email outbox → Announcements." />
        {history.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-xs text-subtle">
                <tr>
                  <th className="px-5 py-2 font-medium">Sent</th>
                  <th className="px-3 py-2 font-medium">Subject</th>
                  <th className="px-3 py-2 font-medium">To</th>
                  <th className="px-3 py-2 font-medium">Delivery</th>
                  <th className="px-5 py-2 font-medium">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {history.map((a) => (
                  <tr key={a.id}>
                    <td className="px-5 py-2.5 text-muted">
                      {formatDateTime(a.sentAt)}
                      {a.sentByName ? <div className="text-xs">by {a.sentByName}</div> : null}
                    </td>
                    <td className="px-3 py-2.5 font-medium text-ink">{a.subject}</td>
                    <td className="px-3 py-2.5 text-muted">
                      {AUDIENCE_LABELS[a.audience]} ({a.recipientCount})
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      <span className="text-emerald-800">{a.delivered} delivered</span>
                      {a.waiting ? <span className="text-muted"> · {a.waiting} waiting</span> : null}
                      {a.problems ? <span className="text-p0"> · {a.problems} with problems</span> : null}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <Link href={`/developer/announcements?from=${a.id}`} className="text-xs text-cobalt-700 underline-offset-2 hover:underline">
                        Use as a starting point
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-5 py-4 text-sm text-muted">Nothing sent yet.</p>
        )}
      </Card>
    </>
  );
}
