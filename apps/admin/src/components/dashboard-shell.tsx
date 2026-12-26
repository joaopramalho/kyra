"use client";

import Link from "next/link";
import posthog from "posthog-js";
import { createBrowserTelemetry } from "@lobbystack/telemetry/browser";
import { isLmcEmailLeadsEnabled, type PilotDashboardCapability } from "@lobbystack/shared";
import { requestJson } from "@/lib/request-json";
import { selectActiveBusiness } from "@/lib/active-business";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { BlocksIcon } from "@/components/ui/blocks";
import { ChartColumnIncreasingIcon } from "@/components/ui/chart-column-increasing";
import { Activity, BadgeDollarSign, Bot, CalendarDaysIcon, CreditCard, DollarSign, Ellipsis, Mail, Store } from "lucide-react";
import { ClipboardCheckIcon } from "@/components/ui/clipboard-check";
import { BrandMark } from "@/components/brand-mark";
import { ReceptionistPresence } from "@/components/voice/receptionist-presence";
import { HomeIcon, type HomeIconHandle } from "@/components/ui/home";
import { MessageSquareMoreIcon } from "@/components/ui/message-square-more";
import { PhoneAnimatedIcon } from "@/components/ui/phone-animated";
import { SettingsIcon } from "@/components/ui/settings";
import { UsersIcon } from "@/components/ui/users";
import { WorkspaceSwitcher } from "@/components/layout/workspace-switcher";
import { Main } from "@/components/layout/main";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { LiveUpgradePlanProvider } from "./live-upgrade-plan-provider";
import { BillingPastDueBanner, type BillingPermissions } from "./billing-past-due-banner";
import { WorkspaceSearchButton, WorkspaceSearchProvider } from "./workspace-search";
import { DashboardTestCallWidget } from "./dashboard-test-call-widget";
import { DashboardUtilityBar } from "./dashboard-utility-bar";
import { DashboardSetupGuideCard } from "./dashboard-setup-guide-card";
import { NavUser } from "./nav-user";
import { UpgradePlanDialogProvider, useOpenUpgradePlanDialog } from "./upgrade-plan-dialog-context";
import { loadRouteNamespaces } from "@/i18n";
import { dashboardSummaryQuery } from "@/lib/dashboard-summary";
import { resolveLocale } from "@/lib/locale";
import { routeNamespaces } from "@/lib/route-namespaces";
import { localizePublicPath } from "@/lib/locale-path";
import { PilotDashboardContext, type SectionLink } from "@/lib/pilot-dashboard-context";

type Business = {
  businessId: string;
  slug?: string;
  role?: string;
  name: string;
  active: boolean;
};

type DashboardShellProps = {
  pilotMode?: boolean;
  pilotCapabilities?: readonly PilotDashboardCapability[];
  pilotBusinessId?: string | undefined;
  pilotEmailEnabled?: boolean;
  children: React.ReactNode;
  user: {
    email: string;
    name: string;
  };
};

type NavigationItem = {
  href: string;
  label: string;
  icon: typeof HomeIcon;
  glyph?: typeof Activity;
  /** Other pages that belong to this entry, so it stays highlighted there. */
  owns?: string[];
};

const AppointmentsIcon = forwardRef<
  HomeIconHandle,
  HTMLAttributes<HTMLDivElement> & { size?: number }
>(({ className, size = 16, ...props }, ref) => {
  useImperativeHandle(
    ref,
    () => ({ startAnimation: () => undefined, stopAnimation: () => undefined }),
    [],
  );
  return (
    <div className={className} {...props}>
      <CalendarDaysIcon size={size} />
    </div>
  );
});
AppointmentsIcon.displayName = "AppointmentsIcon";

async function getBusinesses(): Promise<{ businesses: Business[] }> {
  const response = await fetch("/api/businesses", { credentials: "include" });
  if (!response.ok) throw new Error("Unable to load workspaces.");
  return await response.json() as { businesses: Business[] };
}

function getSidebarDefaultOpen(): boolean {
  if (typeof document === "undefined") return true;
  const value = document.cookie.split("; ").find((entry) => entry.startsWith("sidebar_state="));
  return value?.split("=")[1] !== "false";
}

export function DashboardShell({ children, user, pilotMode = false, pilotCapabilities = [], pilotBusinessId, pilotEmailEnabled = false }: DashboardShellProps) {
  const { t, i18n } = useTranslation("common");
  const pathname = usePathname();
  const view = useSearchParams()?.get("view");
  const contentScrollRef = useRef<HTMLDivElement>(null);
  // Reads what Home and the phone status load; it never asks for it itself.
  const { data } = useQuery({ ...dashboardSummaryQuery({ pilotMode, businessId: pilotBusinessId }), enabled: false });
  const openTasks = data?.actionRequired?.length ?? 0;
  const showEmail = isLmcEmailLeadsEnabled() && (data?.capabilities?.email ?? pilotEmailEnabled);
  const showVoice = data?.capabilities?.voice ?? pilotCapabilities.includes("voice");
  const { sections, ...groups } = useNavigationGroups(pilotMode, pilotCapabilities, showEmail, showVoice);
  const links = [...Object.values(groups).flat(), ...sections.receptionist, ...sections.business]
    .filter((link, index, all) => all.findIndex((other) => other.href === link.href) === index);
  // Fetched once this page has settled, so the next one opens with its words in place.
  const upcomingCopy = [...new Set(links.flatMap((link) => routeNamespaces(link.href.split(/[?#]/)[0]!)))].join(",");
  useEffect(() => {
    const timer = setTimeout(() => void loadRouteNamespaces(i18n, resolveLocale(i18n.resolvedLanguage, i18n.language), upcomingCopy.split(",")).catch(() => undefined), 1500);
    return () => clearTimeout(timer);
  }, [i18n, upcomingCopy]);
  const emailSettingsEnabled = showEmail && pilotCapabilities.includes("email_settings");

  useLayoutEffect(() => {
    const contentScroll = contentScrollRef.current;
    if (!contentScroll) return;
    contentScroll.scrollTop = 0;
    contentScroll.scrollLeft = 0;
  }, [pathname, view]);

  const presence = pilotMode && showVoice && pilotBusinessId ? <ReceptionistPresence businessId={pilotBusinessId} /> : null;

  const shell = (
    <div className="flex h-svh w-full flex-col overflow-hidden bg-background">
      <a href="#dashboard-main-content" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:rounded-xl focus:bg-background focus:p-4">{t("accessibility.skipToContent")}</a>
      {!pilotMode && <BillingBanner />}
      <SidebarProvider
        className="relative min-h-0 flex-1 overflow-hidden max-md:flex-col"
        defaultOpen={getSidebarDefaultOpen()}
        style={{ "--sidebar-width": "15.5rem" } as React.CSSProperties}
      >
        <ReplacementSidebar user={user} pilotMode={pilotMode} groups={groups} presence={presence} openTasks={openTasks} />
        <SidebarInset
          ref={contentScrollRef}
          className="@container/content min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain has-data-[layout=fixed]:h-full peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100%-(var(--spacing)*4))]"
        >
          <MobileHeader presence={presence ? <ReceptionistPresence businessId={pilotBusinessId!} compact /> : null} />
          {!pilotMode && <DashboardUtilityBar />}
          {pilotMode && showVoice && <PilotTestCall />}
          <Main id="dashboard-main-content" tabIndex={-1} className="flex flex-1 flex-col">
            <PilotDashboardContext.Provider value={{ businessId: pilotBusinessId, emailSettingsEnabled, userName: user.name, sections }}>
              {children}
            </PilotDashboardContext.Provider>
          </Main>
        </SidebarInset>
        <MobileTabBar items={groups.general} openTasks={openTasks} />
      </SidebarProvider>
    </div>
  );
  const searchable = <WorkspaceSearchProvider businessId={pilotBusinessId} links={links}>{shell}</WorkspaceSearchProvider>;
  return pilotMode
    ? <UpgradePlanDialogProvider onOpen={() => undefined}>{searchable}</UpgradePlanDialogProvider>
    : <LiveUpgradePlanProvider>{searchable}</LiveUpgradePlanProvider>;
}

/** Home and the receptionist page have their own test buttons; this holds the call they start. */
function PilotTestCall() {
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: getBusinesses });
  const business = selectActiveBusiness(businesses.data?.businesses);
  // The same people the server lets start one.
  if (!business?.slug || !["business_owner", "business_admin"].includes(business.role ?? "")) return null;
  return <DashboardTestCallWidget businessId={business.businessId} businessSlug={business.slug} showTrigger={false} />;
}

function BillingBanner() {
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: getBusinesses });
  const business = businesses.data?.businesses.find((item) => item.active) ?? businesses.data?.businesses[0];
  const billing = useQuery({ queryKey: ["billing", business?.businessId], queryFn: async () => {
    const response = await fetch(`/api/billing?businessId=${encodeURIComponent(business!.businessId)}`, { credentials: "include" });
    if (!response.ok) throw new Error("Billing unavailable");
    return await response.json() as { account: { plan: string | null; subscriptionState: string | null } | null; permissions: BillingPermissions };
  }, enabled: Boolean(business?.businessId) });
  if (!business || !billing.data?.account || !billing.data.permissions) return null;
  return <BillingPastDueBanner businessId={business.businessId} plan={billing.data.account.plan} subscriptionState={billing.data.account.subscriptionState} permissions={billing.data.permissions} />;
}

function useNavigationGroups(pilotMode: boolean, pilotCapabilities: readonly PilotDashboardCapability[], showEmail: boolean, showVoice: boolean) {
  const { t } = useTranslation(["nav", "settings", "agent", "common"]);
  const pilotHas = (capability: PilotDashboardCapability) => pilotCapabilities.includes(capability);
  const general: NavigationItem[] = pilotMode ? [
    { label: t("nav:items.home"), href: "/", icon: HomeIcon },
    ...(showEmail && pilotHas("leads") ? [{ label: t("nav:items.leads"), href: "/leads", icon: UsersIcon, glyph: Mail }] : []),
    ...(showVoice ? [{ label: t("nav:items.calls"), href: "/calls", icon: PhoneAnimatedIcon }] : []),
    ...(showVoice ? [{ label: t("nav:items.appointments"), href: "/appointments", icon: AppointmentsIcon }] : []),
    ...(pilotHas("contacts") ? [{ label: t("nav:items.contacts"), href: "/contacts", icon: UsersIcon }] : []),
  ] : [
    { label: t("nav:items.home"), href: "/", icon: HomeIcon },
    ...(isLmcEmailLeadsEnabled() ? [{ label: t("nav:items.leads"), href: "/leads", icon: UsersIcon }] : []),
    { label: t("nav:items.calls"), href: "/calls", icon: PhoneAnimatedIcon },
    { label: t("nav:items.appointments"), href: "/appointments", icon: AppointmentsIcon },
    { label: t("nav:items.messages"), href: "/messages", icon: MessageSquareMoreIcon },
    { label: t("nav:items.contacts"), href: "/contacts", icon: UsersIcon },
  ];
  // The receptionist and the business each have one menu entry; their pages are tabs.
  const sections: { receptionist: SectionLink[]; business: SectionLink[] } = pilotMode ? {
    receptionist: [
      ...(showVoice ? [{ label: t("agent:sections.basicSettings.title"), href: "/agent" }] : []),
      ...(pilotHas("services") ? [{ label: t("agent:sections.services.title"), href: "/agent/services" }] : []),
      ...(pilotHas("knowledge") ? [{ label: t("agent:sections.knowledge.title"), href: "/agent/knowledge" }] : []),
      ...(showVoice ? [{ label: t("agent:sections.rules.title"), href: "/agent/rules" }] : []),
    ],
    business: [
      ...(pilotHas("business_profile") ? [{ label: t("settings:sections.businessProfile"), href: "/settings/business" }] : []),
      ...(pilotHas("integrations") ? [{ label: t("settings:sections.integrations"), href: "/integrations" }] : []),
      ...(showEmail && pilotHas("email_settings") ? [{ label: t("nav:items.emailSettings"), href: "/settings/email" }] : []),
      ...(pilotHas("business_profile") ? [{ label: t("settings:sections.notifications"), href: "/settings/notifications" }] : []),
    ],
  } : {
    receptionist: (["basicSettings", "services", "knowledge", "rules"] as const).map((key) => ({
      label: t(`agent:sections.${key}.title`), href: key === "basicSettings" ? "/agent" : `/agent/${key}`,
    })),
    business: [],
  };
  const area = (links: SectionLink[], label: string, glyph: typeof Activity): NavigationItem[] =>
    links[0] ? [{ label, href: links[0].href, icon: HomeIcon, glyph, owns: links.map((link) => link.href) }] : [];
  const receptionist: NavigationItem[] = pilotMode
    ? [...area(sections.receptionist, t("nav:items.receptionist"), Bot), ...area(sections.business, t("nav:items.business"), Store)]
    : [
      { label: t("nav:items.health"), href: "/?view=health", icon: HomeIcon, glyph: Activity },
      { label: t("nav:items.receptionist"), href: "/agent", icon: ClipboardCheckIcon },
    ];
  if (pilotMode && showVoice) general.push({ label: t("nav:items.impact"), href: "/?view=impact", icon: HomeIcon, glyph: BadgeDollarSign });
  const reports: NavigationItem[] = pilotMode ? [] : [
    { label: t("nav:items.analytics"), href: "/analytics", icon: ChartColumnIncreasingIcon },
    { label: t("nav:items.impact"), href: "/?view=impact", icon: HomeIcon, glyph: DollarSign },
  ];
  const other: NavigationItem[] = pilotMode ? [] : [
    { label: t("nav:items.plan"), href: "/settings/plan", icon: SettingsIcon, glyph: CreditCard },
    { label: t("settings:sections.integrations"), href: "/integrations", icon: BlocksIcon },
    { label: t("nav:items.settings"), href: "/settings/usage", icon: SettingsIcon },
  ];

  return { general, receptionist, reports, other, sections };
}

/** Longest matching entry wins; Home only matches itself. */
function findActiveHref(items: NavigationItem[], pathname: string, view: string | null | undefined): string | null {
  const path = pathname === "/" && (view === "impact" || view === "health") ? `/?view=${view}` : pathname;
  return items
    .flatMap((item) => [item.href, ...(item.owns ?? [])].map((href) => ({ href, owner: item.href })))
    .filter(({ href }) => href !== "/" && (
      path === href
      || path.startsWith(`${href}/`)
      || (href === "/settings/usage" && path !== "/settings/plan" && path.startsWith("/settings/"))
    ))
    .sort((left, right) => right.href.length - left.href.length)[0]?.owner
    ?? (pathname === "/" && view !== "impact" && items.some((item) => item.href === "/") ? "/" : null);
}

function OpenTasksBadge({ count }: { count: number }) {
  const { t } = useTranslation("nav");
  if (!count) return null;
  return <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-signal px-1.5 text-xs font-semibold text-signal-foreground tabular-nums"><span aria-hidden="true">{count}</span><span className="sr-only">{t("items.openTasks", { count })}</span></span>;
}

function MobileHeader({ presence }: { presence: React.ReactNode }) {
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: getBusinesses });
  const { t } = useTranslation("common");
  return (
    <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-3 border-b bg-card px-4 md:hidden">
      {presence ?? <BrandMark />}
      <span className="ph-mask min-w-0 flex-1 truncate text-[15px] font-semibold">{selectActiveBusiness(businesses.data?.businesses)?.name ?? t("appName")}</span>
      <WorkspaceSearchButton variant="icon" />
    </header>
  );
}

/** The daily pages stay one thumb-tap away; everything else is under More. */
function MobileTabBar({ items, openTasks }: { items: NavigationItem[]; openTasks: number }) {
  const { t } = useTranslation("nav");
  const pathname = usePathname();
  const view = useSearchParams()?.get("view");
  const { openMobile, setOpenMobile } = useSidebar();
  const tabs = ["/", "/calls", "/appointments", "/contacts", "/leads"].flatMap((href) => items.find((item) => item.href === href) ?? []).slice(0, 4);
  const active = findActiveHref(items, pathname, view);
  const cell = "relative flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium tracking-tight text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:text-primary aria-[current=page]:before:absolute aria-[current=page]:before:inset-x-4 aria-[current=page]:before:top-0 aria-[current=page]:before:h-0.5 aria-[current=page]:before:bg-primary";
  return (
    <nav aria-label={t("sidebar.mobileLabel")} className="z-40 flex shrink-0 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
      {tabs.map((item) => (
        <Link aria-current={active === item.href ? "page" : undefined} className={cell} href={item.href} key={item.href}>
          {item.glyph ? <item.glyph className="size-5" /> : <item.icon className="[&_svg]:size-5" size={20} />}
          <span className="max-w-full truncate">{item.label}</span>
          {item.href === "/" && openTasks > 0 ? <span className="absolute top-1.5 left-1/2 ml-1"><OpenTasksBadge count={openTasks} /></span> : null}
        </Link>
      ))}
      <button aria-expanded={openMobile} aria-haspopup="dialog" className={cell} onClick={() => setOpenMobile(true)} type="button"><Ellipsis className="size-5" />{t("items.more")}</button>
    </nav>
  );
}

function ReplacementSidebar({ user, pilotMode, groups, openTasks, presence }: {
  presence: React.ReactNode;
  user: DashboardShellProps["user"];
  pilotMode: boolean;
  groups: Omit<ReturnType<typeof useNavigationGroups>, "sections">;
  openTasks: number;
}) {
  const pathname = usePathname();
  const view = useSearchParams()?.get("view");
  const { t } = useTranslation(["nav", "common"]);
  const { general, receptionist, reports, other } = groups;
  const activeHref = findActiveHref(Object.values(groups).flat(), pathname, view);
  return (
    <Sidebar className="absolute inset-y-0 h-full" collapsible="icon" variant="sidebar">
      <SidebarHeader>
        <div className="flex h-11 items-center gap-2 ps-2 group-data-[collapsible=icon]:h-auto group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-0">
          <BrandMark />
          <span className="flex-1 truncate font-heading text-[15px] font-semibold tracking-[-0.015em] text-sidebar-foreground group-data-[collapsible=icon]:hidden">{t("common:appName")}</span>
          <SidebarTrigger className="hidden text-muted-foreground md:inline-flex" />
        </div>
        <WorkspaceSwitcher allowCreate={!pilotMode} />
        <div className="hidden px-2 pb-1 md:block group-data-[collapsible=icon]:hidden"><WorkspaceSearchButton /></div>
        <div className="hidden justify-center group-data-[collapsible=icon]:flex"><WorkspaceSearchButton variant="icon" /></div>
      </SidebarHeader>
      <SidebarContent>
        <NavigationGroup activeHref={activeHref} items={general} openTasks={openTasks} title={t("nav:sidebar.general")} />
        {receptionist.length > 0 && <NavigationGroup activeHref={activeHref} items={receptionist} title={t("nav:sidebar.agent")} />}
        {reports.length > 0 && <NavigationGroup activeHref={activeHref} items={reports} title={t("nav:items.reports")} />}
        {other.length > 0 && <NavigationGroup activeHref={activeHref} items={other} title={t("nav:sidebar.other")} />}
      </SidebarContent>
      <SidebarFooter>
        {!pilotMode && <DashboardSetupGuideCard />}
        {presence}
        <UserMenu user={user} pilotMode={pilotMode} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function AnimatedNavigationIcon({ icon: Icon, hovered }: { icon: typeof HomeIcon; hovered: boolean }) {
  const iconRef = useRef<{ startAnimation: () => void; stopAnimation: () => void } | null>(null);
  useEffect(() => {
    if (hovered) iconRef.current?.startAnimation();
    else iconRef.current?.stopAnimation();
  }, [hovered]);
  return <Icon ref={iconRef} className="size-4 shrink-0 [&_svg]:size-4" size={16} />;
}

function NavigationGroup({ items, activeHref, title, openTasks = 0 }: { items: NavigationItem[]; activeHref: string | null; title: string; openTasks?: number }) {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const [hoveredItem, setHoveredItem] = useState<string | null>(null);
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{title}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          const active = activeHref === item.href;
          return (
            <SidebarMenuItem key={item.href}>
              <SidebarMenuButton
                onMouseEnter={() => setHoveredItem(item.href)}
                onMouseLeave={() => setHoveredItem(null)}
                onFocus={() => setHoveredItem(item.href)}
                onBlur={() => setHoveredItem(null)}
                isActive={active}
                {...(!isMobile ? { render: <Link href={item.href} /> } : {})}
                tooltip={item.label}
                onClick={() => { if (isMobile) { router.push(item.href); setOpenMobile(false); } }}
              >
                {item.glyph ? <item.glyph className="size-4" /> : <AnimatedNavigationIcon icon={item.icon} hovered={hoveredItem === item.href} />}
                <span className="flex-1">{item.label}</span>
                {item.href === "/" ? <OpenTasksBadge count={openTasks} /> : null}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}


function UserMenu({ user, pilotMode = false }: Pick<DashboardShellProps, "user" | "pilotMode">) {
  const router = useRouter();
  const { i18n } = useTranslation();
  const openUpgradePlanDialog = useOpenUpgradePlanDialog();
  const [signingOut, setSigningOut] = useState(false);
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const billing = useQuery({ queryKey: ["billing", business?.businessId], enabled: !pilotMode && Boolean(business?.businessId), queryFn: () => requestJson<{ account: { plan: string | null } | null; permissions: BillingPermissions; availableCheckoutPlans: Array<"starter" | "pro">; availableCheckoutIntervals: Record<"starter" | "pro", string[]> }>(`/api/billing?businessId=${encodeURIComponent(business!.businessId)}`) });
  const showUpgradeToPro = !pilotMode && billing.data?.permissions.hasCheckoutAccess === true && (billing.data.account?.plan ?? "free_cloud") === "free_cloud" && (billing.data.availableCheckoutPlans ?? []).some(plan => billing.data?.availableCheckoutIntervals[plan].length);
  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const response = await fetch("/api/auth/sign-out", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: "{}" });
      if (!response.ok) return;
      // Remove the prior operator and workspace association before the next
      // person uses this browser session. This is deliberately best-effort.
      try {
        if (posthog.__loaded) {
          const telemetry = createBrowserTelemetry(posthog, { optedOut: false });
          telemetry.reset();
          telemetry.setOptOut(true);
        }
      } catch {
        // Analytics must never block sign-out.
      }
      router.replace(localizePublicPath("/login", resolveLocale(i18n.resolvedLanguage, i18n.language)));
      router.refresh();
    } finally { setSigningOut(false); }
  }
  return <NavUser showAccount={!pilotMode} user={{ ...user, avatar: "" }} onSignOut={() => void signOut()} onUpgradeToPro={openUpgradePlanDialog} showUpgradeToPro={showUpgradeToPro} />;
}
