import { logoutAction } from "@/actions/auth";
import { viewAsAction } from "@/actions/developer";
import { AppShell } from "@/components/app-shell";
import { can, ROLE_LABELS } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import { developerContact } from "@/lib/developer";
import { latestStoryId, shellCounts } from "@/lib/queries";
import { APP_VERSION } from "@/lib/releases";
import { getTickState } from "@/lib/tick";

export const dynamic = "force-dynamic";
/** Pages here send email from buttons; delivery runs after the response, within this limit (Vercel Hobby max). */
export const maxDuration = 60;

export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [counts, latest, tick] = await Promise.all([shellCounts(), latestStoryId(), getTickState()]);
  return (
    <AppShell
      user={user}
      roleLabel={ROLE_LABELS[user.role]}
      canManageStaff={can(user.role, "manage_staff")}
      developer={developerContact()}
      developerTools={!!user.isDeveloper && !user.viewingAs}
      viewingAs={user.viewingAs ? ROLE_LABELS[user.viewingAs] : null}
      endViewAsAction={viewAsAction}
      version={APP_VERSION}
      latestStoryId={latest}
      lastRefreshAt={tick?.lastTickAt ?? null}
      counts={{ ...counts, accessRequests: can(user.role, "manage_staff") ? counts.accessRequests : 0 }}
      logoutAction={logoutAction}
    >
      {children}
    </AppShell>
  );
}
