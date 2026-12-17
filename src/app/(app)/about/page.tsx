import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { Badge, Card, CardHeader } from "@/components/ui/primitives";
import { requirePageUser } from "@/lib/auth/session";
import { developerContact } from "@/lib/developer";
import { APP_VERSION, buildInfo, RELEASES } from "@/lib/releases";
import { formatLongDate } from "@/lib/time";

export const metadata: Metadata = { title: "About" };

// Midday UTC is the same calendar day in Edmonton, whatever the season.
const releaseDate = (d: string) => formatLongDate(Date.parse(`${d}T12:00:00Z`));

export default async function AboutPage() {
  await requirePageUser("read_news");
  const build = buildInfo();
  const developer = developerContact();

  return (
    <>
      <PageHeader title="About News Desk" description="The version you're using and what has changed in each release." />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card>
          <CardHeader title="CAEDM News Desk" description="News monitoring for the Communications team of the Catholic Archdiocese of Edmonton." />
          <dl className="space-y-3 px-5 py-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted">Version</dt>
              <dd>
                <Badge className="border-maroon-200 bg-maroon-50 text-maroon-800" data-testid="app-version">
                  {APP_VERSION}
                </Badge>
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Released</dt>
              <dd className="text-ink">{releaseDate(RELEASES[0].date)}</dd>
            </div>
            {build.commit ? (
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Build</dt>
                <dd className="font-mono text-xs text-ink">{build.commit}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Developer</dt>
              <dd className="text-right text-ink">
                {developer.name}
                <br />
                <a href={`mailto:${developer.email}`} className="text-xs text-cobalt-700 underline-offset-2 hover:underline">
                  {developer.email}
                </a>
              </dd>
            </div>
          </dl>
        </Card>

        <Card>
          <CardHeader title="Release history" />
          <ol className="divide-y divide-line">
            {RELEASES.map((r, i) => (
              <li key={r.version} className="px-5 py-4" data-testid="release">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-mono text-sm font-semibold text-maroon-800">{r.version}</span>
                  <span className="font-medium text-ink">{r.title}</span>
                  {i === 0 ? <Badge className="border-emerald-200 bg-emerald-50 text-emerald-800">Current</Badge> : null}
                  <span className="ml-auto text-xs text-muted">{releaseDate(r.date)}</span>
                </div>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-ink">
                  {r.highlights.map((h) => (
                    <li key={h}>{h}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </>
  );
}
