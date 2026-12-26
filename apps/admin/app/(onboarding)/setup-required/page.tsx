import { isLmcPilotSetupRequired, PAYMENT_REQUIRED_PATH } from "@lobbystack/domain";
import { isPilotMode } from "@lobbystack/shared";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { getAuthDatabase, getSession } from "@/lib/auth";
import { activeBusinessIdForUser, getAppDatabase, suspendedBusinessForUser } from "@/lib/api-helpers";
import { localizePublicPath } from "@/lib/locale-path";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { BrandMark } from "@/components/brand-mark";
import { ManagedOwnerSetup } from "@/components/managed-owner-setup";
import { OwnerSetupIntro } from "@/components/owner-setup-intro";

export const dynamic = "force-dynamic";

/** No workspace data is exposed before the trusted pilot bootstrap completes. */
export default async function SetupRequiredPage() {
  if (!isPilotMode(process.env)) notFound();
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const session = await getSession(new Headers(requestHeaders));
  if (!session) redirect(localizePublicPath("/login", locale));

  if (await suspendedBusinessForUser(session.user.id)) redirect(PAYMENT_REQUIRED_PATH);
  if (!await isLmcPilotSetupRequired({ database: getAppDatabase().db, authDatabase: getAuthDatabase().db }, session.user.id)) notFound();

  const linked = Boolean(await activeBusinessIdForUser(session.user.id));

  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-4 py-12 sm:px-6">
      <div className="w-full max-w-xl">
        <p className="flex items-center gap-2.5 font-heading text-lg font-semibold"><BrandMark />Lead My Company</p>
        <div className="mt-6 rounded-xl border border-border bg-card p-6 sm:p-8">
          <OwnerSetupIntro accountId={session.user.id} linked={linked}>{linked ? <ManagedOwnerSetup /> : null}</OwnerSetupIntro>
        </div>
      </div>
    </main>
  );
}
