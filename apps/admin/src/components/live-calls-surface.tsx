"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { CallRow, type CallSummary } from "@/components/call-row";
import { EmptyState, LoadError } from "@/components/load-error";
import { PageHeader } from "@/components/page-header";
import { SearchField } from "@/components/search-field";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { VoiceBars } from "@/components/voice/voice-bars";
import { selectActiveBusiness } from "@/lib/active-business";
import { classifyCall, type CallResult } from "@/lib/call-outcome";
import { dayKey, formatDayHeading } from "@/lib/duration";
import { requestJson } from "@/lib/request-json";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { cn } from "@/lib/utils";
import { phoneSearchTerm } from "@/lib/workspace-search";

type Business = { businessId: string; active: boolean };

const PAGE = 50;
const LIMIT = 100;
const callEvents = "call.started call.updated call.completed recording.available";
const filters: Array<{ key: "all" | "booked" | "message" | "transferred" | "failed"; matches: CallResult[] }> = [
  { key: "all", matches: [] },
  { key: "booked", matches: ["booked"] },
  { key: "message", matches: ["message"] },
  { key: "transferred", matches: ["transferred"] },
  { key: "failed", matches: ["failed"] },
];

export function LiveCallsSurface() {
  const { i18n, t } = useTranslation("calls");
  const linkedSearch = useSearchParams()?.get("search") ?? "";
  const [term, setTerm] = useState(linkedSearch);
  const [search, setSearch] = useState(linkedSearch);
  const [limit, setLimit] = useState(PAGE);
  const [filter, setFilter] = useState<(typeof filters)[number]["key"]>("all");
  useEffect(() => { if (linkedSearch) { setTerm(linkedSearch); setSearch(linkedSearch); setFilter("all"); setLimit(PAGE); } }, [linkedSearch]);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(term.trim()), 250);
    return () => clearTimeout(timer);
  }, [term]);

  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const businessId = selectActiveBusiness(businesses.data?.businesses)?.businessId;
  const refetchInterval = useLiveRefresh(businessId, "calls", callEvents);
  const calls = useQuery({
    queryKey: ["calls", businessId, search, limit],
    queryFn: ({ signal }) => requestJson<{ calls: CallSummary[] }>(`/api/calls?businessId=${encodeURIComponent(businessId!)}&limit=${limit}${search ? `&search=${encodeURIComponent(phoneSearchTerm(search))}` : ""}`, { signal }),
    enabled: Boolean(businessId),
    placeholderData: keepPreviousData,
    refetchInterval,
  });

  const rows = calls.data?.calls ?? [];
  const wanted = filters.find((item) => item.key === filter)!.matches;
  const days = useMemo(() => {
    const groups = new Map<string, CallSummary[]>();
    for (const call of rows) {
      if (wanted.length && !wanted.includes(classifyCall(call))) continue;
      const key = dayKey(call.startedAt);
      groups.set(key, [...(groups.get(key) ?? []), call]);
    }
    return [...groups.values()];
  }, [rows, wanted]);
  const failed = businesses.isError || (calls.isError && !calls.data);

  return (
    <div className="flex flex-1 flex-col gap-6">
      <PageHeader actions={<LiveCount businessId={businessId} />} description={t("page.description")} title={t("page.title")} />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SearchField label={t("filters.searchPlaceholder")} onChange={(value) => { setTerm(value); setLimit(PAGE); }} value={term} />
        <div aria-label={t("filters.result")} className="flex flex-wrap gap-1 max-md:rounded-2xl max-md:bg-muted max-md:p-1" role="group">
          {filters.map(({ key }) => (
            <button
              aria-pressed={filter === key}
              className="h-9 rounded-full px-3.5 text-sm max-md:flex-auto max-md:rounded-xl max-md:px-1.5 max-md:text-[13px] font-medium text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-foreground aria-pressed:text-background"
              key={key} onClick={() => setFilter(key)} type="button"
            >{t(`filters.${key}`)}</button>
          ))}
        </div>
      </div>
      {failed ? <LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : calls.refetch())} retrying={calls.isFetching || businesses.isFetching} title={t("page.loadFailed")} />
        : !calls.data ? <div className="flex flex-col gap-3"><Skeleton className="h-6 w-28" /><Skeleton className="h-80 rounded-xl" /></div>
        : days.length ? days.map((day) => (
          <section className="flex flex-col gap-2" key={dayKey(day[0]!.startedAt)}>
            <h2 className="type-item-title">{formatDayHeading(day[0]!.startedAt, i18n.language)}</h2>
            <Surface className="divide-y overflow-hidden">{day.map((call) => <CallRow call={call} key={call.id} />)}</Surface>
          </section>
        ))
        : search || filter !== "all"
          ? <EmptyState action={<Button onClick={() => { setTerm(""); setFilter("all"); }} variant="outline">{t("filters.clear")}</Button>} title={t("table.noMatches")}>{t("table.noMatchesHint")}</EmptyState>
          : <EmptyState title={t("table.emptyTitle")}>{t("table.empty")}</EmptyState>}
      {calls.data && rows.length >= limit && !failed
        ? limit < LIMIT
          ? <Button className="self-center" loading={calls.isFetching} loadingLabel={t("page.showMore")} onClick={() => setLimit(LIMIT)} variant="outline">{t("page.showMore")}</Button>
          : <p className="text-center text-sm text-muted-foreground">{t("page.searchOlder")}</p>
        : null}
    </div>
  );
}

function LiveCount({ businessId }: { businessId: string | undefined }) {
  const { t, i18n } = useTranslation("calls");
  useLiveRefresh(businessId, "active-calls", callEvents);
  const active = useQuery({
    queryKey: ["active-calls", businessId],
    queryFn: () => requestJson<{ active: number }>(`/api/calls/active?businessId=${encodeURIComponent(businessId!)}`),
    enabled: Boolean(businessId),
    retry: false,
    refetchInterval: 5_000,
  });
  if (active.isLoading || !businessId) return <Skeleton className="h-8 w-28 rounded-full" />;
  // A count that stopped updating must not pass for a live one.
  const count = active.isError || active.fetchStatus === "paused" || !active.data || Date.now() - active.dataUpdatedAt > 15_000 ? null : active.data.active;
  return (
    <p aria-live="polite" className="flex items-center gap-2 text-sm" data-testid="live-call-indicator">
      <VoiceBars className={cn("h-5", count === null ? "text-muted-foreground" : "text-primary")} state={count ? "live" : count === null ? "off" : "idle"} />
      {count === null ? t("page.liveUnavailable") : count === 0 ? t("page.liveNone") : t("page.liveCount", { count, formatted: count.toLocaleString(i18n.language) })}
    </p>
  );
}
