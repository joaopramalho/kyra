"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { ArrowRight, CalendarDays, CornerDownLeft, ListFilter, LoaderCircle, Mail, Phone, Plus, Search, SlidersHorizontal, UserRound, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { loadRouteNamespaces } from "@/i18n";
import { selectActiveBusiness } from "@/lib/active-business";
import { classifyCall, describeCall } from "@/lib/call-outcome";
import { formatRelativeTime, resolveLocale } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";
import { cn } from "@/lib/utils";
import { highlightSearch, matchesSearch, phoneSearchTerm, revealSetting, searchSettings, startsSearch } from "@/lib/workspace-search";
import type { LeadRow } from "../../../../packages/domain/src/server/leads";
import { CallResultBadge, type CallSummary } from "./call-row";
import { LeadStatusBadge } from "./lead-status";
import { VisitStatusBadge } from "./visit-status";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

type Destination = { href: string; label: string };
type Business = { businessId: string; active: boolean; role?: string };
type Visit = { id: string; contactId: string | null; contactName: string | null; contactPhone: string | null; startsAt: string; timezone: string; serviceName: string; status: string };
type EmailLead = { id: string; name: string | null; email: string; subject: string };
type Result = { id: string; href: string; title: string; detail?: string | null; icon: typeof Phone; aside?: ReactNode; personal?: boolean };
type Group = { id: string; title: string; results: Result[] };

const SHOWN = 5;
const SearchContext = createContext<() => void>(() => undefined);

const noSubscription = () => () => undefined;
const isApple = () => /mac|iphone|ipad/i.test(navigator.platform);

/** Owns the one search dialog, so the shortcut works wherever the buttons are. */
export function WorkspaceSearchProvider({ links, businessId, children }: { links: Destination[]; businessId: string | undefined; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  // A setting opened in a new tab arrives with its anchor before the page has loaded it.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    return searchSettings.some(({ href }) => href === `${window.location.pathname}#${id}`) ? revealSetting(id) : undefined;
  }, []);
  return (
    <SearchContext.Provider value={() => setOpen(true)}>
      {children}
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent
          className="flex max-h-[min(42rem,76dvh)] flex-col gap-0 overflow-hidden rounded-2xl p-0 max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-0 max-sm:rounded-none sm:top-[12vh] sm:max-w-2xl sm:translate-y-0"
          overlayClassName="bg-black/50"
          showCloseButton={false}
        >
          <SearchPanel businessId={businessId} links={links} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </SearchContext.Provider>
  );
}

export function WorkspaceSearchButton({ variant = "field" }: { variant?: "field" | "icon" }) {
  const { t } = useTranslation("nav");
  const show = useContext(SearchContext);
  const apple = useSyncExternalStore(noSubscription, isApple, () => true);
  if (variant === "icon") {
    return (
      <Tooltip>
        <TooltipTrigger render={<Button aria-label={t("search.open")} onClick={show} size="icon-lg" variant="ghost"><Search /></Button>} />
        <TooltipContent side="right">{t("search.open")}</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <button
      aria-keyshortcuts="Meta+K Control+K"
      className="flex h-9 w-full items-center gap-2 rounded-xl border border-input bg-card ps-3 pe-1.5 text-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onClick={show} type="button"
    >
      <Search aria-hidden="true" className="size-4" />
      <span className="flex-1 text-start">{t("search.open")}</span>
      <Key>{apple ? "⌘K" : "Ctrl K"}</Key>
    </button>
  );
}

function Key({ children }: { children: ReactNode }) {
  return <kbd aria-hidden="true" className="flex h-6 min-w-6 items-center justify-center rounded-md border bg-muted px-1.5 font-sans text-xs text-muted-foreground [&_svg]:size-3">{children}</kbd>;
}

function SearchPanel({ links, businessId, onClose }: { links: Destination[]; businessId: string | undefined; onClose: () => void }) {
  const { t, i18n } = useTranslation(["nav", "agent", "settings", "calls", "contacts", "common"]);
  const pathname = usePathname();
  const router = useRouter();
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const typed = term.trim();

  // Badges on calls and leads use copy that other pages may not have loaded yet.
  useEffect(() => { void loadRouteNamespaces(i18n, resolveLocale(i18n.resolvedLanguage, i18n.language), ["calls", "contacts"]).catch(() => undefined); }, [i18n]);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed), typed ? 180 : 0);
    return () => clearTimeout(timer);
  }, [typed]);

  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const tenant = businessId ?? business?.businessId;
  const canManage = Boolean(business?.role && ["business_owner", "business_admin"].includes(business.role));
  const can = (href: string) => links.some((link) => link.href === href);
  const searching = query.length >= 2;
  const path = (route: string, search: string, limit = SHOWN) => `/api/${route}?${new URLSearchParams({ businessId: tenant!, limit: String(limit), search })}`;
  const remote = { placeholderData: keepPreviousData, retry: 1, staleTime: 15_000 } as const;

  const leads = useQuery({
    ...remote, queryKey: ["search", "leads", tenant, searching ? query : ""],
    queryFn: tenant && can("/contacts") ? ({ signal }) => requestJson<{ contacts: LeadRow[]; pagination: { total: number } }>(path("contacts", searching ? query : ""), { signal }) : skipToken,
  });
  const calls = useQuery({
    ...remote, queryKey: ["search", "calls", tenant, query],
    queryFn: tenant && searching && can("/calls") ? ({ signal }) => requestJson<{ calls: CallSummary[]; pagination: { total: number } }>(path("calls", phoneSearchTerm(query), 4), { signal }) : skipToken,
  });
  const visits = useQuery({
    ...remote, queryKey: ["search", "visits", tenant, query],
    queryFn: tenant && searching && can("/appointments") ? ({ signal }) => requestJson<{ appointments: Visit[] }>(path("appointments", phoneSearchTerm(query), 4), { signal }) : skipToken,
  });
  const emails = useQuery({
    ...remote, queryKey: ["search", "emails", tenant, query],
    queryFn: tenant && searching && can("/leads") ? ({ signal }) => requestJson<{ items: EmailLead[] }>(path("leads", query, 4), { signal }) : skipToken,
  });
  const sources = [leads, calls, visits, emails];
  const pending = query !== typed || sources.some((source) => source.isFetching);
  const failed = sources.filter((source) => source.isError);
  // What is listed may still answer the previous text, so Enter waits for this one.
  const stale = Boolean(typed) && (query !== typed || sources.some((source) => source.isPlaceholderData || source.isLoading));
  const [opening, setOpening] = useState(false);

  const groups = useMemo<Group[]>(() => {
    const locale = i18n.language;
    const phone = (value: string | null) => value ? formatPhoneNumberDisplay(value, locale) : null;
    const show = typed.length >= 2;
    const settings = searchSettings.filter(({ href, managerOnly }) => links.some((link) => link.href === href.split(/[?#]/)[0]) && (!managerOnly || canManage));
    const pages: Result[] = links
      .filter((link) => matchesSearch(typed, link.label))
      .map((link) => ({ id: link.href, href: link.href, title: link.label, icon: ArrowRight }));
    const shortcuts: Result[] = settings
      .map((setting) => ({ ...setting, label: t(setting.title as "nav:search.open"), page: links.find((link) => link.href === setting.href.split(/[?#]/)[0])!.label }))
      .filter(({ label, keywords, page }) => typed ? matchesSearch(typed, label, page, t(`nav:search.keywords.${keywords}` as "nav:search.open")) && !matchesSearch(typed, page) || startsSearch(typed, label) : false)
      .map(({ href, label, page, managerOnly }) => ({ id: href, href, title: label, detail: page, icon: managerOnly ? Plus : SlidersHorizontal }));
    const goTo: Group = { id: "pages", title: t("nav:search.pages"), results: typed ? [...pages, ...shortcuts].slice(0, 6) : pages };
    const people: Group = {
      id: "leads", title: t(show ? "nav:items.contacts" : "nav:search.recentLeads"),
      results: (typed && !show ? [] : leads.data?.contacts ?? []).map((lead) => {
        const number = phone(lead.phone);
        const title = lead.name ?? number ?? lead.email ?? t("nav:search.unnamed");
        return { id: `lead-${lead.id}`, href: `/contacts/${lead.id}`, title, detail: [number, lead.email].filter((value) => value && value !== title).join(" · ") || null, icon: UserRound, aside: <LeadStatusBadge status={lead.status} />, personal: true };
      }),
    };
    const total = leads.data?.pagination.total ?? 0;
    if (show && total > people.results.length) people.results.push({ id: "all-leads", href: `/contacts?search=${encodeURIComponent(query)}`, title: t("nav:search.allLeads", { count: total, formatted: total.toLocaleString(locale) }), icon: ListFilter });
    if (!typed) return [people, goTo].filter((group) => group.results.length);

    const time = (value: string, timeZone?: string) => new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(new Date(value));
    const visitGroup: Group = { id: "visits", title: t("nav:items.appointments"), results: (show ? visits.data?.appointments ?? [] : []).map((visit) => ({
      id: `visit-${visit.id}`, href: visit.contactId ? `/contacts/${visit.contactId}` : "/appointments", title: visit.contactName ?? phone(visit.contactPhone) ?? t("nav:search.unnamed"),
      detail: visit.serviceName, icon: CalendarDays, aside: <>{["booked", "confirmed"].includes(visit.status) ? null : <VisitStatusBadge status={visit.status} />}<time className="tabular-nums" dateTime={visit.startsAt}>{time(visit.startsAt, visit.timezone)}</time></>, personal: true,
    })) };
    const callGroup: Group = { id: "calls", title: t("nav:items.calls"), results: (show ? calls.data?.calls ?? [] : []).map((call) => ({
      id: `call-${call.id}`, href: `/calls/${call.id}`, title: call.contactName ?? phone(call.contactPhone) ?? t("nav:search.unnamed"),
      detail: describeCall(call, locale, i18n.getFixedT(null, "calls")) ?? phone(call.contactPhone), icon: Phone,
      aside: <><CallResultBadge className="max-sm:hidden" result={classifyCall(call)} /><time className="tabular-nums" dateTime={call.startedAt}>{formatRelativeTime(call.startedAt, locale)}</time></>, personal: true,
    })) };
    const callTotal = calls.data?.pagination.total ?? 0;
    if (show && callTotal > callGroup.results.length) callGroup.results.push({ id: "all-calls", href: `/calls?search=${encodeURIComponent(query)}`, title: t("nav:search.allCalls", { count: callTotal, formatted: callTotal.toLocaleString(locale) }), icon: ListFilter });
    const emailGroup: Group = { id: "emails", title: t("nav:items.leads"), results: (show ? emails.data?.items ?? [] : []).map((email) => ({
      id: `email-${email.id}`, href: `/leads?lead=${email.id}`, title: email.name || email.email, detail: email.subject, icon: Mail, personal: true,
    })) };
    const records = [people, visitGroup, callGroup, emailGroup];
    // Someone typing the start of a page name wants the page, not a person who shares the letters.
    return (goTo.results.some((result) => startsSearch(typed, result.title)) ? [goTo, ...records] : [...records, goTo]).filter((group) => group.results.length);
  }, [calls.data, canManage, emails.data, i18n, leads.data, links, query, t, typed, visits.data]);

  const results = groups.flatMap((group) => group.results);
  const active = results.find((result) => result.id === chosen) ?? results[0];
  const optionId = (id: string) => `${listId}-${id}`;

  useEffect(() => {
    if (chosen) document.getElementById(`${listId}-${chosen}`)?.scrollIntoView?.({ block: "nearest" });
    else list.current?.scrollTo?.({ top: 0 });
  }, [chosen, listId, typed]);

  const goToIds = new Set(groups.find((group) => group.id === "pages")?.results.map((result) => result.id));
  useEffect(() => {
    if (!opening || stale) return;
    setOpening(false);
    if (active) open(active);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only the answer arriving should open it
  }, [opening, stale]);

  function open(result: Result, newTab = false) {
    if (newTab) { window.open(result.href, "_blank", "noopener"); return; }
    onClose();
    router.push(result.href);
    settle(result);
  }
  function settle(result: Result) {
    const [target, anchor] = result.href.split("#");
    // The page under the dialog gets focus back when it closes, so wait for that first.
    if (anchor) setTimeout(() => revealSetting(anchor), target === pathname ? 150 : 0);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && typed && stale && !results.length) { event.preventDefault(); setOpening(true); return; }
    if (!results.length) return;
    const index = active ? results.indexOf(active) : -1;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      setChosen(results[(index + step + results.length) % results.length]!.id);
    } else if (event.key === "Enter" && active) {
      event.preventDefault();
      if (stale && !chosen && !goToIds.has(active.id)) setOpening(true);
      else open(active, event.metaKey || event.ctrlKey);
    }
  }

  return <>
    <DialogTitle className="sr-only">{t("nav:search.open")}</DialogTitle>
    <div className="flex h-14 shrink-0 items-center gap-3 border-b ps-4 pe-2 sm:ps-5">
      {typed && pending ? <LoaderCircle aria-hidden="true" className="size-5 shrink-0 animate-spin text-muted-foreground" /> : <Search aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />}
      <input
        aria-activedescendant={active ? optionId(active.id) : undefined}
        aria-autocomplete="list" aria-controls={listId} aria-expanded={results.length > 0} aria-label={t(can("/contacts") ? "nav:search.placeholder" : "nav:search.pagesPlaceholder")}
        autoCapitalize="none" autoComplete="off" autoCorrect="off" autoFocus
        className="ph-no-capture h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        enterKeyHint="go" maxLength={200}
        onChange={(event) => { setTerm(event.target.value); setChosen(null); setOpening(false); }} onKeyDown={onKeyDown}
        placeholder={t(can("/contacts") ? "nav:search.placeholder" : "nav:search.pagesPlaceholder")} role="combobox" spellCheck={false} type="text" value={term}
      />
      <DialogClose render={<Button aria-label={t("common:accessibility.close")} size="icon-lg" variant="ghost"><X /></Button>} />
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2" ref={list}>
      <div aria-label={t("nav:search.results")} id={listId} role="listbox">
        {groups.map((group) => (
          <div aria-labelledby={optionId(`title-${group.id}`)} className="pb-2 last:pb-0" key={group.id} role="group">
            <h3 className="px-3 pt-2 pb-1 text-[13px] font-medium text-muted-foreground" id={optionId(`title-${group.id}`)}>{group.title}</h3>
            {group.results.map((result) => (
              <Link
                aria-selected={result === active}
                className="flex min-h-11 items-center gap-3 rounded-xl px-3 py-1.5 text-start outline-none aria-selected:bg-accent"
                href={result.href} id={optionId(result.id)} key={result.id}
                onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; onClose(); settle(result); }}
                onPointerMove={() => { if (result !== active) setChosen(result.id); }}
                role="option" tabIndex={-1}
              >
                <result.icon aria-hidden="true" className={cn("size-4 shrink-0", result === active ? "text-accent-foreground" : "text-muted-foreground")} />
                <span className={cn("min-w-0 flex-1", result.personal && "ph-mask")}>
                  <span className="block truncate text-[15px] leading-6 font-medium"><Highlighted term={typed} text={result.title} /></span>
                  {result.detail ? <span className="block truncate text-sm leading-5 text-muted-foreground"><Highlighted term={typed} text={result.detail} /></span> : null}
                </span>
                {result.aside ? <span className="flex shrink-0 items-center gap-3 text-sm text-muted-foreground">{result.aside}</span> : null}
              </Link>
            ))}
          </div>
        ))}
      </div>
      {typed && !results.length && !failed.length ? (
        <div className="px-3 py-8 text-center">
          <p className="type-item-title">{t(pending ? "nav:search.searching" : "nav:search.noneTitle", { term: typed })}</p>
          {pending ? null : <p className="mt-1 text-sm text-muted-foreground">{t("nav:search.none")}</p>}
        </div>
      ) : null}
      {failed.length && !pending ? (
        <div className="m-1 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 px-3 py-2" role="alert">
          <p className="text-sm">{t("nav:search.failed")}</p>
          <Button onClick={() => failed.forEach((source) => void source.refetch())} size="sm" variant="outline">{t("common:loadError.retry")}</Button>
        </div>
      ) : null}
    </div>
    <p aria-live="polite" className="sr-only">{typed && !pending ? t("nav:search.count", { count: results.length }) : ""}</p>
    <div aria-hidden="true" className="flex h-11 shrink-0 items-center gap-5 border-t bg-muted/40 px-5 text-[13px] text-muted-foreground max-sm:hidden">
      <span className="flex items-center gap-1.5"><Key>↑</Key><Key>↓</Key>{t("nav:search.hint.move")}</span>
      <span className="flex items-center gap-1.5"><Key><CornerDownLeft /></Key>{t("nav:search.hint.open")}</span>
      <span className="flex items-center gap-1.5"><Key>Esc</Key>{t("nav:search.hint.close")}</span>
    </div>
  </>;
}

function Highlighted({ term, text }: { term: string; text: string }) {
  if (!term) return text;
  return highlightSearch(term, text).map((part, index) => part.match ? <mark className="bg-transparent font-semibold text-primary" key={index}>{part.text}</mark> : part.text);
}
