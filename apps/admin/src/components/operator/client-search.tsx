"use client";

import Link from "next/link";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";

import { SearchShortcutKey } from "@/components/search-shortcut";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { requestJson } from "@/lib/request-json";

type Found = { id: string; name: string; ownerEmail: string | null };

/** Opens any client from any screen. */
export function ClientSearch() {
  const { t } = useTranslation("internal");
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(term.trim()), 150);
    return () => clearTimeout(timer);
  }, [term]);
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setTerm(""); setOpen(true); }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const clients = useQuery({
    queryKey: ["operator-client-search", query],
    queryFn: open ? ({ signal }) => requestJson<{ data: Found[] }>(`/api/internal/superadmin/clients?limit=8&search=${encodeURIComponent(query)}`, { signal }) : skipToken,
    staleTime: 10_000,
  });
  const settled = query === term.trim() && !clients.isFetching;
  const found = clients.data?.data ?? [];

  /** Arrow keys walk the results; Enter in the box opens the first one. */
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const links = [...event.currentTarget.querySelectorAll<HTMLElement>("a[href]")];
    const index = links.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? index + 1 : index - 1;
      if (next < 0) event.currentTarget.querySelector("input")?.focus();
      else links[Math.min(next, links.length - 1)]?.focus();
    } else if (event.key === "Enter" && index === -1 && settled) links[0]?.click();
  }

  return <>
    <Button aria-label={t("search.open")} aria-keyshortcuts="Meta+K Control+K" className="text-muted-foreground" onClick={() => { setTerm(""); setOpen(true); }} type="button" variant="outline">
      <Search aria-hidden="true" /><span className="hidden lg:inline">{t("search.open")}</span><span className="hidden lg:inline"><SearchShortcutKey /></span>
    </Button>
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent>
        <DialogTitle>{t("search.open")}</DialogTitle>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- arrow keys only add to the native tab order */}
        <div className="flex min-w-0 flex-col gap-3" onKeyDown={move}>
          <Input aria-label={t("search.placeholder")} autoFocus maxLength={160} onChange={(event) => setTerm(event.target.value)} placeholder={t("search.placeholder")} type="search" value={term} />
          <div aria-busy={!settled} className="-mx-2 max-h-[55vh] min-h-24 overflow-y-auto">
            {clients.isError ? <p className="px-3 py-3 text-sm text-destructive" role="alert">{t("search.failed")}</p>
              : clients.isPending ? <p className="px-3 py-3 text-sm text-muted-foreground">{t("search.searching")}</p>
                : found.length === 0 ? <p className="px-3 py-3 text-sm text-muted-foreground" role="status">{t("search.empty", { term: query })}</p>
                  : <>{query ? null : <h3 className="px-3 py-1 text-sm text-muted-foreground">{t("search.recent")}</h3>}
                    {found.map((client) => (
                      <Link className="flex min-h-11 items-center justify-between gap-4 rounded-xl px-3 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring" href={`/internal/clients/${client.id}`} key={client.id} onClick={() => setOpen(false)}>
                        <span className="truncate font-medium">{client.name}</span><span className="truncate text-muted-foreground">{client.ownerEmail}</span>
                      </Link>
                    ))}</>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
