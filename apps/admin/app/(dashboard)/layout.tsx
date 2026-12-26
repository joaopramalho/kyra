import type { Metadata } from "next";
import {
  hasPilotDashboardCapability,
  isPilotMode,
  isLmcEmailLeadsEnabled,
  pilotDashboardCapabilityForPath,
  type PilotDashboardCapability,
} from "@lobbystack/shared";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { getActiveOnboardingState, isLmcPilotSetupRequired, resolveLmcPilotPageAccess, resolveOnboardingRoute, PAYMENT_REQUIRED_PATH } from "@lobbystack/domain";
import { RootDocument, appMetadata } from "@/app/root-document";
import { DashboardShell } from "@/components/dashboard-shell";
import { getAuthDatabase, getSession } from "@/lib/auth";
import { getAppDatabase, suspendedBusinessForUser } from "@/lib/api-helpers";
import { localizePublicPath } from "@/lib/locale-path";
import { localeFromRequestHeaders, PATHNAME_HEADER } from "@/lib/locale-request";
import { routeNamespaces } from "@/lib/route-namespaces";
import "../globals.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = appMetadata;

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const { locale, source } = localeFromRequestHeaders(requestHeaders);
  const session = await getSession(new Headers(requestHeaders));
  if (!session) redirect(localizePublicPath("/login", locale));
  const pilotMode = isPilotMode(process.env);
  if (await suspendedBusinessForUser(session.user.id)) redirect(PAYMENT_REQUIRED_PATH);
  const pathname = requestHeaders.get(PATHNAME_HEADER) ?? "/";
  if (!isLmcEmailLeadsEnabled() && (pathname === "/leads" || pathname === "/settings/email")) notFound();
  let pilotCapabilities: PilotDashboardCapability[] = [];
  let pilotBusinessId: string | undefined;
  let pilotEmailEnabled = false;
  if (pilotMode) {
    const access = await resolveLmcPilotPageAccess({database:getAppDatabase().db,authDatabase:getAuthDatabase().db},session.user.id);
    if (!access) {
      // A verified new account has no tenant yet; explain manual pilot setup
      // instead of making a legitimate signup appear to have failed.
      if (await isLmcPilotSetupRequired({database:getAppDatabase().db,authDatabase:getAuthDatabase().db}, session.user.id)) redirect("/setup-required");
      // Never weaken the guard for unverified, revoked, foreign or
      // misconfigured workspaces.
      notFound();
    }
    const requiredCapability = pilotDashboardCapabilityForPath(pathname);
    pilotBusinessId = access.tenantId;
    pilotEmailEnabled = access.emailEnabled;
    pilotCapabilities = access.capabilities;
    if (pathname !== "/" && (!requiredCapability || !hasPilotDashboardCapability(pilotCapabilities, requiredCapability))) notFound();
    if (!pilotEmailEnabled && (requiredCapability === "leads" || requiredCapability === "email_settings")) notFound();
  } else {
    const onboarding = await getActiveOnboardingState(getAppDatabase().db, session.user.id);
    if (onboarding.stage !== "complete") redirect(resolveOnboardingRoute(onboarding.stage));
  }
  return (
    <RootDocument locale={locale} localeSource={source} namespaces={routeNamespaces(requestHeaders.get(PATHNAME_HEADER) ?? "/")}>
      <DashboardShell
        pilotMode={pilotMode}
        pilotCapabilities={pilotCapabilities}
        pilotBusinessId={pilotBusinessId}
        pilotEmailEnabled={pilotEmailEnabled}
        user={{
          email: session.user.email ?? "",
          name: session.user.name ?? session.user.email ?? "",
        }}
      >
        {children}
      </DashboardShell>
    </RootDocument>
  );
}
