"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { CLIENT_TABS, type ClientTab } from "@/lib/client-board";

export function ClientTabs({ tenantId, current, attention }: { tenantId: string; current: ClientTab; attention: Partial<Record<ClientTab, number>> }) {
  const { t } = useTranslation("internal");
  return (
    <nav aria-label={t("client.sections")} className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] md:mx-0 md:px-0">
      <ul className="flex w-max gap-6">
        {CLIENT_TABS.map((tab) => (
          <li key={tab}>
            <Link aria-current={tab === current ? "page" : undefined} className="flex h-11 items-center gap-2 border-b-2 border-transparent text-sm font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:border-primary aria-[current=page]:text-foreground" href={`/internal/clients/${tenantId}?tab=${tab}`}>
              {t(`client.tab.${tab}`)}
              {attention[tab] ? <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500/15 px-1.5 text-xs text-amber-900 tabular-nums dark:text-amber-200">{attention[tab]}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
