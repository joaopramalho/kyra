"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Bell, Search } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { SidebarTrigger } from "./ui/sidebar";
import { Input } from "./ui/input";

type Destination = { href: string; label: string };
type Recent = {
  actionRequired: Array<{ title: string; callId?: string | null }>;
  recentCalls: Array<{ id: string; contactName: string | null; contactPhone: string | null }>;
  failures?: Array<{ id: string }>;
};

export function WorkspaceSearch({ links, businessId, pilotMode }: {
  links: Destination[]; businessId: string | undefined; pilotMode: boolean;
}) {
  const { t } = useTranslation("nav");
  const [panel, setPanel] = useState<"search" | "alerts" | null>(null);
  const [term, setTerm] = useState("");
  // Observe the authenticated Home cache without an additional request.
  const { data, isError } = useQuery<Recent>({
    queryKey: pilotMode ? ["dashboard", businessId] : ["dashboard"], queryFn: skipToken,
  });
  const recent = isError ? undefined : data;
  const voice = links.some(link => link.href === "/calls");
  const tasks = (recent?.actionRequired ?? []).map(item => ({
    label: item.title || t("search.tasks"),
    href: voice && item.callId ? "/calls/" + encodeURIComponent(item.callId) : "/#follow-ups",
  }));
  const alerts = [...tasks];
  if (voice && recent?.failures?.length) alerts.unshift({ label: t("items.health"), href: "/?view=health" });
  const calls = voice ? (recent?.recentCalls ?? []).map(call => ({
    label: call.contactName || call.contactPhone || t("items.calls"),
    href: "/calls/" + encodeURIComponent(call.id),
  })) : [];
  const results = panel === "alerts" ? alerts : [...links, ...tasks, ...calls].filter(item =>
    item.label.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setTerm("");
        setPanel("search");
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  return <>
    <div className="hidden h-16 shrink-0 items-center gap-3 border-b bg-card px-6 md:flex">
      <SidebarTrigger />
      <button onClick={() => { setTerm(""); setPanel("search"); }} className="flex items-center gap-2 rounded-xl border px-3 py-2 text-sm text-muted-foreground">
        <Search className="size-4" />{t("search.placeholder")}<kbd className="hidden text-xs lg:inline">⌘ K</kbd>
      </button>
      <button aria-label={t("search.alerts")} className="relative rounded-xl p-2 hover:bg-muted" onClick={() => setPanel("alerts")}>
        <Bell className="size-4" />{!!alerts.length && <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />}
      </button>
    </div>
    <Dialog open={panel !== null} onOpenChange={open => { if (!open) setPanel(null); }}>
      <DialogContent className="lmc-workspace">
        <DialogTitle>{t(panel === "alerts" ? "search.alerts" : "search.placeholder")}</DialogTitle>
        {panel === "search" && <Input autoFocus aria-label={t("search.placeholder")} value={term} onChange={e => setTerm(e.target.value)} />}
        <div className="max-h-[55vh] overflow-y-auto">
          {results.map((item, i) => <Link key={item.href + i} href={item.href} className="block rounded-xl p-3 text-sm hover:bg-accent" onClick={() => setPanel(null)}>{item.label}</Link>)}
          {!results.length && <p className="text-sm text-muted-foreground">{t(panel === "alerts" ? "search.clear" : "search.none")}</p>}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
