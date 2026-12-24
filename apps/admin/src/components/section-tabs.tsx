"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useContext } from "react";

import { PilotDashboardContext } from "@/lib/pilot-dashboard-context";

/** Tabs for the pages that make up one settings area. */
export function SectionTabs({ area, label }: { area: "receptionist" | "business"; label: string }) {
  const pathname = usePathname();
  const tabs = useContext(PilotDashboardContext).sections?.[area] ?? [];
  if (tabs.length < 2) return null;
  const current = [...tabs].sort((a, b) => b.href.length - a.href.length)
    .find((tab) => pathname === tab.href || pathname.startsWith(`${tab.href}/`))?.href;
  return (
    <nav aria-label={label} className="-mx-4 overflow-x-auto border-b px-4 [scrollbar-width:none] md:mx-0 md:px-0">
      <ul className="flex w-max gap-6">
        {tabs.map((tab) => (
          <li key={tab.href}>
            <Link
              aria-current={tab.href === current ? "page" : undefined}
              className="flex h-11 items-center border-b-2 border-transparent text-sm font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:border-primary aria-[current=page]:text-foreground"
              href={tab.href}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
