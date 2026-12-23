import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Banknote, Building2, LayoutDashboard, AudioLines } from "lucide-react";
import { isPilotMode, pilotAdminRoute } from "@lobbystack/shared";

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

  const navigation = [
    { href: "/internal", label: t("navigation.overview"), icon: LayoutDashboard, active: pathname === "/internal" },
    { href: "/internal/clients", label: t("navigation.clients"), icon: Building2, active: pathname.startsWith("/internal/clients") },
    { href: "/internal/commercial", label: t("navigation.billing"), icon: Banknote, active: pathname.startsWith("/internal/commercial") },
    // Billing is closed while the affiliate programme is off; don't link to a missing page.
  ].filter((item) => !isPilotMode(process.env) || pilotAdminRoute(item.href, { affiliateProgramEnabled: affiliateProgramEnabled() }));

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <Link href="/internal" className="flex items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="flex size-9 items-center justify-center rounded-full bg-livery text-white">
              <AudioLines className="size-5" aria-hidden="true" />
            </span>
            <span>
              <span className="block font-heading text-base font-semibold leading-tight">Lead My Company</span>
              <span className="block text-xs text-muted-foreground">{t("navigation.superAdmin")}</span>
            </span>
          </Link>
          <nav className="flex items-center gap-1 rounded-full border border-border bg-muted/40 p-1 text-sm" aria-label={t("navigation.ariaLabel")}>
            {navigation.map((item) => (
              <Link
                aria-current={item.active ? "page" : undefined}
                className={`flex items-center gap-2 rounded-full px-3 py-1.5 font-medium transition-colors ${item.active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:bg-card/70 hover:text-foreground"}`}
                href={item.href}
                key={item.href}
              >
                <item.icon className="size-4" aria-hidden="true" /> {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:py-10">{children}</main>
    </div>
  );
}
