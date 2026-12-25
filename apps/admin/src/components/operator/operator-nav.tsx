"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Banknote, Building2, LayoutDashboard, PhoneCall } from "lucide-react";

const pages = [
  { href: "/internal", label: "overview", icon: LayoutDashboard },
  { href: "/internal/clients", label: "clients", icon: Building2 },
  { href: "/internal/evaluations", label: "evaluations", icon: PhoneCall },
  { href: "/internal/commercial", label: "billing", icon: Banknote },
] as const;

export function OperatorNav({ available }: { available: string[] }) {
  const { t } = useTranslation("internal");
  const pathname = usePathname();
  return (
    <nav aria-label={t("navigation.ariaLabel")} className="order-last flex w-full items-center gap-1 overflow-x-auto rounded-full border bg-muted/40 p-1 text-sm md:order-none md:w-auto">
      {pages.filter((page) => available.includes(page.href)).map(({ href, label, icon: Icon }) => (
        <Link
          aria-current={(href === "/internal" ? pathname === href : pathname.startsWith(href)) ? "page" : undefined}
          className="flex flex-1 items-center justify-center gap-2 rounded-full px-3 py-1.5 font-medium text-muted-foreground transition-colors outline-none hover:bg-card/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-sm"
          href={href} key={href}
        ><Icon aria-hidden="true" className="size-4" />{t(`navigation.${label}`)}</Link>
      ))}
    </nav>
  );
}
