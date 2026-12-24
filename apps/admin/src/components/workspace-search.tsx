"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { ArrowRight, Phone, Search, UserRound, type LucideIcon } from "lucide-react";

import type { LeadRow } from "../../../../packages/domain/src/server/leads";
import { CallResultBadge, type CallSummary } from "@/components/call-row";
import { LeadStatusBadge } from "@/components/lead-status";
import { selectActiveBusiness } from "@/lib/active-business";
import { classifyCall, describeCall } from "@/lib/call-outcome";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";
import { matchesSearch, matchesText, pageKeywords } from "@/lib/workspace-search";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Skeleton } from "./ui/skeleton";

type Destination = { href: string; label: string };
type Result = {
  key: string;
  href: string;
  icon: LucideIcon;
  title: string;
  detail?: string | null;
  aside?: React.ReactNode;
  /** Names, numbers and what callers said stay out of session replays. */
  personal?: boolean;
};
type Group = { key: "pages" | "leads" | "calls" | "latestCalls"; items: Result[]; total: number };
type LeadList = { contacts: LeadRow[]; pagination: { total: number } };
type CallList = { calls: CallSummary[]; pagination: { total: number } };

const SHOWN = 5;
const MIN_LENGTH = 2;

/** Finds pages, and the leads and calls this person may open. */
export function WorkspaceSearch({ links, businessId: knownBusinessId, compact = false }: {
  links: Destination[]; businessId: string | undefined; compact?: boolean;
}) {
  const { t } = useTranslation("nav");
  const [open, setOpen] = useState(false);
  const [isApple, setIsApple] = useState(true);
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: knownBusinessId ? skipToken : () => requestJson<{ businesses: Array<{ businessId: string; active: boolean }> }>("/api/businesses"),
  });
  const businessId = knownBusinessId ?? selectActiveBusiness(businesses.data?.businesses)?.businessId;

  useEffect(() => {
    if (compact) return;
    setIsApple(/mac|iphone|ipad/i.test(navigator.platform));
    const shortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [compact]);

  const show = () => setOpen(true);
  const icon = <Button aria-label={t("search.open")} className={compact ? undefined : "hidden group-data-[collapsible=icon]:inline-flex"} onClick={show} size={compact ? "icon-lg" : "icon"} variant="ghost"><Search /></Button>;

  return <>
    {icon}
    {compact ? null : (
      <button className="flex h-9 w-full items-center gap-2 rounded-xl border bg-background px-3 text-sm text-muted-foreground outline-none group-data-[collapsible=icon]:hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={show} type="button">
        <Search aria-hidden="true" className="size-4" /><span className="flex-1 text-start">{t("search.open")}</span><kbd aria-hidden="true" className="font-sans text-xs">{isApple ? "⌘K" : "Ctrl K"}</kbd>
      </button>
    )}
    <Dialog onOpenChange={setOpen} open={open}>
      {/* Anchored near the top, so the field stays put while results come and go. */}
      <DialogContent className="top-3 flex max-h-[calc(100dvh-1.5rem)] max-w-[calc(100%-1.5rem)] translate-y-0 flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:top-[12vh] sm:max-h-[70vh] sm:max-w-xl" showCloseButton={false}>
        <DialogTitle className="sr-only">{t("search.open")}</DialogTitle>
        <SearchPanel businessId={businessId} links={links} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  </>;
}

function SearchPanel({ links, businessId, onClose }: { links: Destination[]; businessId: string | undefined; onClose: () => void }) {
  const { t, i18n } = useTranslation("nav");
  const { t: tCalls } = useTranslation("calls");
  const [value, setValue] = useState("");
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const term = value.trim();
  const can = (href: string) => Boolean(businessId) && links.some((link) => link.href === href);
  const canFindLeads = can("/contacts");
  const canFindCalls = can("/calls");

  useEffect(() => {
    const timer = setTimeout(() => setQuery(term), 180);
    return () => clearTimeout(timer);
  }, [term]);
  useEffect(() => { list.current?.scrollTo?.({ top: 0 }); }, [term]);

  const url = (path: string) => `/api/${path}?businessId=${encodeURIComponent(businessId!)}&limit=${SHOWN}&offset=0${query ? `&search=${encodeURIComponent(query)}` : ""}`;
  const longEnough = query.length >= MIN_LENGTH;
  const leads = useQuery({
    queryKey: ["search-leads", businessId, query],
    queryFn: canFindLeads && longEnough ? ({ signal }) => requestJson<LeadList>(url("contacts"), { signal }) : skipToken,
    placeholderData: keepPreviousData,
  });
  // With nothing typed, the latest calls are the likeliest thing to look for.
  const calls = useQuery({
    queryKey: ["search-calls", businessId, query],
    queryFn: canFindCalls && (longEnough || !query) ? ({ signal }) => requestJson<CallList>(url("calls"), { signal }) : skipToken,
    placeholderData: keepPreviousData,
  });

  const phone = (number: string | null) => number ? formatPhoneNumberDisplay(number, i18n.language) : null;
  const toLead = (lead: LeadRow): Result => ({
    key: `lead-${lead.id}`, href: `/contacts/${encodeURIComponent(lead.id)}`, icon: UserRound, personal: true,
    title: lead.name ?? phone(lead.phone) ?? lead.email ?? t("search.unnamed"),
    detail: lead.name ? phone(lead.phone) ?? lead.email : null,
    aside: <LeadStatusBadge status={lead.status} />,
  });
  const toCall = (call: CallSummary): Result => ({
    key: `call-${call.id}`, href: `/calls/${encodeURIComponent(call.id)}`, icon: Phone, personal: true,
    title: call.contactName ?? phone(call.contactPhone) ?? t("search.unnamed"),
    detail: [formatRelativeTime(call.startedAt, i18n.language), describeCall(call, i18n.language, tCalls)].filter(Boolean).join(" · "),
    aside: <CallResultBadge result={classifyCall(call)} />,
  });

  /**
   * Answers to an earlier term stay up while the next ones load, but only those
   * that still match, so Enter never opens somebody the person didn't type.
   */
  const settled = (source: { isPlaceholderData: boolean }) => query === term && !source.isPlaceholderData;
  const answers = <Row,>(source: { isPlaceholderData: boolean }, rows: Row[] | undefined, text: (row: Row) => Array<string | null | undefined>) =>
    (rows ?? []).filter((row) => settled(source) || matchesText(text(row), term));

  const pages = links
    .filter((link) => matchesSearch([link.label, t(`search.keywords.${pageKeywords[link.href] ?? "none"}`, { defaultValue: "" })].join(" "), term))
    .map((link): Result => ({ key: `page-${link.href}`, href: link.href, icon: ArrowRight, title: link.label }));
  const foundLeads = term.length >= MIN_LENGTH && canFindLeads ? answers(leads, leads.data?.contacts, (row) => [row.name, row.phone, row.email]) : [];
  const foundCalls = canFindCalls && (term.length >= MIN_LENGTH || !term) ? answers(calls, calls.data?.calls, (row) => [row.contactName, row.contactPhone]) : [];
  const total = (source: { isPlaceholderData: boolean }, data: { pagination: { total: number } } | undefined, shown: number) => settled(source) ? data?.pagination.total ?? shown : shown;

  const pageGroup: Group = { key: "pages", items: pages, total: pages.length };
  const callGroup: Group = { key: term ? "calls" : "latestCalls", items: foundCalls.map(toCall), total: term ? total(calls, calls.data, foundCalls.length) : foundCalls.length };
  // Pages answer at once and lead, so late results never move what Enter opens.
  const groups = (term
    ? [pageGroup, { key: "leads", items: foundLeads.map(toLead), total: total(leads, leads.data, foundLeads.length) } satisfies Group, callGroup]
    : [callGroup, pageGroup]).filter((group) => group.items.length > 0);

  const looking = term.length >= MIN_LENGTH && (
    (canFindLeads && !leads.isError && !settled(leads)) || (canFindCalls && !calls.isError && !settled(calls))
    || leads.isLoading || calls.isLoading
  );
  const failed = !looking && ((leads.isError && term.length >= MIN_LENGTH) || (calls.isError && (term.length >= MIN_LENGTH || !term)));
  const waitingForCalls = !term && canFindCalls && calls.isLoading;
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  const canFindPeople = canFindLeads || canFindCalls;
  const placeholder = t(canFindPeople ? "search.placeholder" : "search.pagesPlaceholder");
  const message = looking ? t("search.searching")
    : count || failed ? null
    : term.length < MIN_LENGTH && canFindPeople ? t("search.keepTyping")
    : t(canFindPeople ? "search.none" : "search.noPages", { term });

  return (
    <Autocomplete.Root autoHighlight="always" inline items={groups} itemToStringValue={(item: Result) => item.title} keepHighlight mode="none" onValueChange={(next, details) => { if (details.reason !== "item-press") setValue(next); }} open value={value}>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <Search aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
        <Autocomplete.Input aria-label={placeholder} autoFocus className="ph-mask h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden" enterKeyHint="go" placeholder={placeholder} type="search" />
        <Button onClick={() => value ? setValue("") : onClose()} size="sm" variant="ghost">{t(value ? "search.clear" : "search.close")}</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2" ref={list}>
        {waitingForCalls ? <div className="flex flex-col gap-2 p-2"><Skeleton className="h-4 w-24" /><Skeleton className="h-11 rounded-xl" /><Skeleton className="h-11 rounded-xl" /></div> : null}
        <Autocomplete.List>
          {(group: Group) => (
            <Autocomplete.Group className="pb-2" items={group.items} key={group.key}>
              <Autocomplete.GroupLabel className="flex justify-between gap-4 px-3 pt-2 pb-1 text-sm text-muted-foreground">
                <span>{t(`search.groups.${group.key}`)}</span>
                {group.total > group.items.length ? <span className="tabular-nums">{t("search.showing", { shown: group.items.length, total: group.total.toLocaleString(i18n.language) })}</span> : null}
              </Autocomplete.GroupLabel>
              <Autocomplete.Collection>
                {(item: Result) => (
                  <Autocomplete.Item
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                    key={item.key}
                    nativeButton={false}
                    onClick={onClose}
                    render={<Link href={item.href} />}
                    value={item}
                  >
                    <item.icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className={item.personal ? "ph-mask block truncate font-medium" : "block truncate"}>{item.title}</span>
                      {item.detail ? <span className="ph-mask block truncate text-muted-foreground tabular-nums">{item.detail}</span> : null}
                    </span>
                    {item.aside}
                  </Autocomplete.Item>
                )}
              </Autocomplete.Collection>
            </Autocomplete.Group>
          )}
        </Autocomplete.List>
        {failed ? (
          <div className="flex items-center justify-between gap-4 px-3 py-2" role="alert">
            <p className="text-sm text-destructive">{t("search.failed")}</p>
            <Button onClick={() => { if (leads.isError) void leads.refetch(); if (calls.isError) void calls.refetch(); }} size="sm" variant="outline">{t("search.retry")}</Button>
          </div>
        ) : null}
        <p className={message ? "px-3 py-2 text-sm text-muted-foreground" : "sr-only"} role="status">{message ?? (term ? t("search.found", { count }) : "")}</p>
      </div>
      <div aria-hidden="true" className="hidden shrink-0 gap-4 border-t px-5 py-2.5 text-xs text-muted-foreground sm:flex">
        <span><kbd className="font-sans font-medium text-foreground">↑↓</kbd> {t("search.keys.move")}</span>
        <span><kbd className="font-sans font-medium text-foreground">↵</kbd> {t("search.keys.open")}</span>
        <span><kbd className="font-sans font-medium text-foreground">Esc</kbd> {t("search.keys.close")}</span>
      </div>
    </Autocomplete.Root>
  );
}
