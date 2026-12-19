"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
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
  upcoming?: Array<{ id: string; contactName: string | null; serviceName: string | null }>;
  failures?: Array<{ id: string }>;
};

export function WorkspaceSearch({
  links,
  businessId,
  pilotMode,
  profile,
  section,
  children,
}: {
  profile: ReactNode;
  children?: ReactNode;
  section: string;
  links: Destination[];
  businessId: string | undefined;
  pilotMode: boolean;
}) {
  const { t } = useTranslation("nav");
  const router = useRouter();
  const [panel, setPanel] = useState<"search" | "alerts" | null>(null);
  const [term, setTerm] = useState("");
  // Observe the authenticated Home cache without an additional request.
  const { data, isError } = useQuery<Recent>({
    queryKey: pilotMode ? ["dashboard", businessId] : ["dashboard"],
    queryFn: skipToken,
  });
  const recent = isError ? undefined : data;
  const voice = links.some((link) => link.href === "/calls");
  const tasks = (recent?.actionRequired ?? []).map((item) => ({
    label: item.title || t("search.tasks"),
    href: voice && item.callId ? "/calls/" + encodeURIComponent(item.callId) : "/#follow-ups",
  }));
  const alerts = [...tasks];
  if (voice && recent?.failures?.length) alerts.unshift({ label: t("items.health"), href: "/?view=health" });
  const calls = voice
    ? (recent?.recentCalls ?? []).map((call) => ({
        label: call.contactName || call.contactPhone || t("items.calls"),
        href: "/calls/" + encodeURIComponent(call.id),
      }))
    : [];
  const visits = voice
    ? (recent?.upcoming ?? []).map((visit) => ({
        label: [visit.contactName, visit.serviceName].filter(Boolean).join(" · ") || t("items.appointments"),
        href: "/appointments?id=" + encodeURIComponent(visit.id),
      }))
    : [];
  const results =
    panel === "alerts"
      ? alerts
      : [...links, ...tasks, ...calls, ...visits].filter((item) =>
          item.label.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()),
        );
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
  return (
    <>
      <header className="lmc-top">
        <SidebarTrigger aria-label="Toggle sidebar" />
        <span className="lmc-crumb">{t(section)}</span>
        {children}
        <button
          type="button"
          aria-label={t("search.placeholder")}
          onClick={() => {
            setTerm("");
            setPanel("search");
          }}
          className="lmc-find"
        >
          <Search size={17} />
          <span>{t("search.placeholder")}</span>
          <kbd>⌘ K</kbd>
        </button>
        <button
          type="button"
          aria-label={t("search.alerts")}
          className="relative rounded-xl p-2 hover:bg-muted"
          onClick={() => setPanel("alerts")}
        >
          <Bell size={18} />
          {!!alerts.length && <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />}
        </button>
        <div className="lmc-profile">{profile}</div>
      </header>
      <Dialog
        open={panel !== null}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
      >
        <DialogContent className="lmc-workspace">
          <DialogTitle>{t(panel === "alerts" ? "search.alerts" : "search.placeholder")}</DialogTitle>
          {panel === "search" && (
            <Input
              onKeyDown={(event) => {
                if (event.key === "Enter" && results[0] && !event.nativeEvent.isComposing) {
                  setPanel(null);
                  router.push(results[0].href);
                }
              }}
              aria-label={t("search.placeholder")}
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
          )}
          <div className="ph-mask max-h-[55vh] overflow-y-auto">
            {results.map((item, i) => (
              <Link
                key={item.href + i}
                href={item.href}
                className="block rounded-xl p-3 text-sm hover:bg-accent"
                onClick={() => setPanel(null)}
              >
                {item.label}
              </Link>
            ))}
            {!results.length && (
              <p className="text-sm text-muted-foreground">{t(panel === "alerts" ? "search.clear" : "search.none")}</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
