"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";

import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

type Destination = { href: string; label: string };
type Customer = { id: string; name: string | null; phone: string | null };

/** Finds pages, and customers when this person may open them. */
export function WorkspaceSearch({ links, businessId, compact = false }: {
  links: Destination[]; businessId: string | undefined; compact?: boolean;
}) {
  const { t, i18n } = useTranslation("nav");
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const canFindCustomers = Boolean(businessId) && links.some((link) => link.href === "/contacts");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(term.trim()), 200);
    return () => clearTimeout(timer);
  }, [term]);

  const customers = useQuery({
    queryKey: ["search-customers", businessId, query],
    queryFn: open && canFindCustomers && query.length >= 2
      ? ({ signal }) => requestJson<{ contacts: Customer[] }>(`/api/contacts?businessId=${encodeURIComponent(businessId!)}&limit=8&offset=0&search=${encodeURIComponent(query)}`, { signal })
      : skipToken,
  });

  useEffect(() => {
    if (compact) return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setTerm("");
        setOpen(true);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [compact]);

  const show = () => { setTerm(""); setOpen(true); };
  const pages = links.filter((link) => link.label.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
  const found = query.length >= 2 ? customers.data?.contacts ?? [] : [];
  const searching = customers.isFetching || query !== term.trim();
  const row = "flex min-h-11 items-center justify-between gap-4 rounded-xl px-3 text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";

  return <>
    {compact
      ? <Button aria-label={t("search.open")} onClick={show} size="icon-lg" variant="ghost"><Search /></Button>
      : <button className="flex h-9 w-full items-center gap-2 rounded-xl border bg-background px-3 text-sm text-muted-foreground outline-none group-data-[collapsible=icon]:hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={show} type="button">
          <Search aria-hidden="true" className="size-4" /><span className="flex-1 text-start">{t("search.open")}</span><kbd className="font-sans text-xs">⌘K</kbd>
        </button>}
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogContent>
        <DialogTitle>{t("search.open")}</DialogTitle>
        <Input aria-label={t("search.placeholder")} autoFocus onChange={(event) => setTerm(event.target.value)} placeholder={t(canFindCustomers ? "search.placeholder" : "search.pagesPlaceholder")} type="search" value={term} />
        <div className="-mx-2 max-h-[55vh] overflow-y-auto">
          {found.length > 0 && <h3 className="px-3 pt-1 pb-1 text-sm text-muted-foreground">{t("items.contacts")}</h3>}
          {found.map((customer) => {
            const phone = customer.phone ? formatPhoneNumberDisplay(customer.phone, i18n.language) : null;
            return (
              <Link className={row} href={`/contacts/${customer.id}`} key={customer.id} onClick={() => setOpen(false)}>
                <span className="ph-mask truncate font-medium">{customer.name ?? phone ?? t("search.unnamed")}</span>
                {customer.name && phone ? <span className="ph-mask shrink-0 text-muted-foreground tabular-nums">{phone}</span> : null}
              </Link>
            );
          })}
          {pages.length > 0 && <h3 className="px-3 pt-3 pb-1 text-sm text-muted-foreground">{t("search.pages")}</h3>}
          {pages.map((page) => <Link className={row} href={page.href} key={page.href} onClick={() => setOpen(false)}>{page.label}</Link>)}
          {customers.isError && query.length >= 2 ? <p className="px-3 py-2 text-sm text-destructive" role="alert">{t("search.failed")}</p> : null}
          {!pages.length && !found.length && !customers.isError ? <p className="px-3 py-2 text-sm text-muted-foreground" role="status">{t(searching && canFindCustomers ? "search.searching" : "search.none")}</p> : null}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
