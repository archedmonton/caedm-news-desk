import Image from "next/image";
import Link from "next/link";
import type * as React from "react";
import { HelpProvider, HelpTrigger } from "@/components/help";
import { Button, Card } from "@/components/ui/primitives";
import { developerContact } from "@/lib/developer";

/** Layout for signed-out pages (invitation, password reset): logo, heading, one card and the page's own help. */
export function AuthShell({ heading, intro, help, children }: { heading: string; intro?: string; help: string; children: React.ReactNode }) {
  return (
    <HelpProvider developer={developerContact()} signedIn={false} context={help}>
      <div className="relative flex min-h-dvh items-center justify-center bg-paper px-4 py-12">
        <div aria-hidden className="brand-stripe absolute inset-x-0 top-0 h-1.5" />
        <div className="absolute right-4 top-4">
          <HelpTrigger variant="ghost" />
        </div>
        <main className="w-full max-w-md">
          <Image src="/caedm-logo.png" alt="The Catholic Archdiocese of Edmonton" width={310} height={144} priority className="mx-auto h-auto w-[190px]" />
          <p className="mt-3 text-center text-xs font-semibold uppercase tracking-wider text-muted">News Desk</p>
          <h1 className="mt-2 text-center font-serif text-2xl font-semibold text-maroon-700">{heading}</h1>
          {intro ? <p className="mt-1 text-center text-sm text-muted">{intro}</p> : null}
          <Card className="mt-6 p-6">{children}</Card>
        </main>
      </div>
    </HelpProvider>
  );
}

/** Explains why a link can't be used and what to do next. */
export function AuthProblem({
  icon,
  title,
  children,
  action = { href: "/login", label: "Go to the sign-in page", primary: false },
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  action?: { href: string; label: string; primary?: boolean };
}) {
  const dev = developerContact();
  return (
    <div className="space-y-4 text-sm" data-testid="auth-problem">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 shrink-0 text-maroon-700">{icon}</span>
        <div>
          <h2 className="font-semibold text-ink">{title}</h2>
          <div className="mt-1 text-muted">{children}</div>
        </div>
      </div>
      <Button asChild variant={action.primary ? "default" : "outline"} className="w-full">
        <Link href={action.href}>{action.label}</Link>
      </Button>
      <p className="text-xs text-muted">
        Need help? Contact {dev.name} at{" "}
        <a href={`mailto:${dev.email}`} className="text-cobalt-700 underline">
          {dev.email}
        </a>
        .
      </p>
    </div>
  );
}
