import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { isPilotMode, pilotAdminRoute } from "@lobbystack/shared";

import { ClientSearch } from "@/components/operator/client-search";
import { OperatorMenu } from "@/components/operator/operator-menu";
import { OperatorNav } from "@/components/operator/operator-nav";
import { affiliateProgramEnabled } from "@/lib/affiliate-program";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { PATHNAME_HEADER } from "@/lib/locale-request";
import { requireSuperAdminEnrollmentSession, requireSuperAdminSession, SuperAdminAccessError } from "@/lib/superadmin";

export const dynamic = "force-dynamic";

export default async function InternalLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const pathname = requestHeaders.get(PATHNAME_HEADER) ?? "/internal";
  if (pathname.startsWith("/internal/mfa")) return children;

  try {
    await requireSuperAdminSession(new Headers(requestHeaders));
  } catch (error) {
    if (error instanceof SuperAdminAccessError && error.status === 401) {
      redirect(`/en/login?returnTo=${encodeURIComponent(pathname)}`);
    }
    // redirect() works by throwing, so it has to run outside the catch.
    const canEnroll = await requireSuperAdminEnrollmentSession(new Headers(requestHeaders)).then(() => true, () => false);
    if (canEnroll) redirect("/internal/mfa/setup");
    notFound();
  }

  const { locale } = localeFromRequestHeaders(requestHeaders);
  const t = (key: string) => translateInternal(locale, key);

  // Billing is closed while the affiliate programme is off; don't link to a missing page.
  const available = ["/internal", "/internal/clients", "/internal/commercial"].filter((href) => !isPilotMode(process.env) || pilotAdminRoute(href, { affiliateProgramEnabled: affiliateProgramEnabled() }));

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 md:flex-nowrap">
          <Link href="/internal" className="flex items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <BrandMark className="size-9" />
            <span>
              <span className="block font-heading text-base font-semibold leading-tight">Lead My Company</span>
              <span className="block text-xs text-muted-foreground">{t("navigation.superAdmin")}</span>
            </span>
          </Link>
          <OperatorNav available={available} />
          <div className="flex items-center gap-1"><ClientSearch /><OperatorMenu /></div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:py-10">{children}</main>
    </div>
  );
}
