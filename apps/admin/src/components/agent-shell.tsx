"use client";

import Link from "next/link";
import { useContext } from "react";
import { PilotDashboardContext } from "@/lib/pilot-dashboard-context";
import { usePathname } from "next/navigation";
import { useTranslation } from "react-i18next";

import { NestedPageSurfaceProvider } from "@/components/page-surface";
import { PageHeader } from "@/components/page-header";

export function AgentShell({ children }: { children: React.ReactNode }) {
  const { businessId } = useContext(PilotDashboardContext);
  const pathname = usePathname();
  const { t } = useTranslation("agent");
  const section = pathname.includes("/knowledge") ? "knowledge" : pathname.includes("/services") ? "services" : pathname.includes("/rules") ? "rules" : "basicSettings";
  return (
    <section className="lmc-config flex flex-1 flex-col gap-6">
      <PageHeader description={t(`sections.${section}.description`)} title={t(`sections.${section}.title`)} />
      {!businessId && (
        <nav className="flex flex-wrap gap-1 border-b pb-2" aria-label={t("nav:items.agentSettings")}>
          {(["basicSettings", "rules", "knowledge", "services"] as const).map(key => (
            <Link key={key} href={key === "basicSettings" ? "/agent" : `/agent/${key}`}
              aria-current={key === section ? "page" : undefined}
              className="rounded-xl px-3 py-2 text-sm text-muted-foreground hover:bg-muted aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground">
              {t(`sections.${key}.title`)}
            </Link>
          ))}
        </nav>
      )}
      <div className="w-full"><NestedPageSurfaceProvider>{children}</NestedPageSurfaceProvider></div>
    </section>
  );
}
