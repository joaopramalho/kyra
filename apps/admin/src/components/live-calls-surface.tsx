"use client";

import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { CallRow, type CallSummary } from "@/components/call-row";
import { ExportButton } from "@/components/export-button";
import { EmptyState, LoadError } from "@/components/load-error";
import { PageHeader } from "@/components/page-header";
import { FilterTabs } from "@/components/filter-tabs";
import { useUrlState } from "@/lib/use-url-state";
import { SearchField } from "@/components/search-field";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { VoiceBars } from "@/components/voice/voice-bars";
import { selectActiveBusiness } from "@/lib/active-business";
import { classifyCall, describeCall, type CallResult } from "@/lib/call-outcome";
import { dayKey, formatCallDuration, formatDayHeading } from "@/lib/duration";
import { formatDateTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson } from "@/lib/request-json";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { cn } from "@/lib/utils";
import { phoneSearchTerm } from "@/lib/workspace-search";

type Business = { businessId: string; active: boolean };
type CallPage = { calls: CallSummary[]; pagination?: { limit: number; offset: number; hasNext: boolean } };

const PAGE = 50;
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
  const [filter, setFilter] = useState<(typeof filters)[number]["key"]>("all");
  const [term, setTerm] = useUrlState("search", (value) => { setSearch(value); setFilter("all"); });
  const [search, setSearch] = useState(term.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSearch(term.trim()), 250);
    return () => clearTimeout(timer);
  }, [term]);

  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const businessId = selectActiveBusiness(businesses.data?.businesses)?.businessId;
  const refetchInterval = useLiveRefresh(businessId, "calls", callEvents);
  const listUrl = `/api/calls?businessId=${encodeURIComponent(businessId ?? "")}${search ? `&search=${encodeURIComponent(phoneSearchTerm(search))}` : ""}`;
  const calls = useInfiniteQuery({
    queryKey: ["calls", businessId, search],
    queryFn: ({ signal, pageParam }) => requestJson<CallPage>(`${listUrl}&limit=${PAGE}&offset=${pageParam}`, { signal }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.pagination?.hasNext ? last.pagination.offset + last.pagination.limit : undefined,
    enabled: Boolean(businessId),
    placeholderData: keepPreviousData,
    refetchInterval,
  });

  // A call that comes in between two pages pushes the last one onto the next page too.
  const rows = useMemo(() => [...new Map((calls.data?.pages ?? []).flatMap((page) => page.calls).map((call) => [call.id, call])).values()], [calls.data]);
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
      <PageHeader actions={<>
        <LiveCount businessId={businessId} />
        {businessId ? <ExportButton
          columns={[t("export.date"), t("export.name"), t("export.phone"), t("export.result"), t("export.summary"), t("export.duration")]}
          fileName={t("export.fileName")}
          loadPage={async (offset) => {
            const page = await requestJson<CallPage>(`${listUrl}&limit=100&offset=${offset}`);
            return { hasNext: page.pagination?.hasNext ?? false, rows: page.calls.filter((call) => !wanted.length || wanted.includes(classifyCall(call))).map((call) => [
              formatDateTime(call.startedAt, i18n.language, { dateStyle: "short", timeStyle: "short" }), call.contactName, call.contactPhone ? formatPhoneNumberDisplay(call.contactPhone, i18n.language) : null,
              t(`result.${classifyCall(call)}`), describeCall(call, i18n.language, t), formatCallDuration(call.durationSeconds ?? call.providerDurationSeconds, i18n.language),
            ]) };
          }}
        /> : null}
      </>} description={t("page.description")} title={t("page.title")} />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SearchField label={t("filters.searchPlaceholder")} onChange={setTerm} value={term} />
        <FilterTabs label={t("filters.result")} onChange={setFilter} options={filters.map(({ key }) => ({ value: key, label: t(`filters.${key}`) }))} value={filter} />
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
      {calls.hasNextPage && !failed
        ? <Button className="self-center" loading={calls.isFetchingNextPage} loadingLabel={t("page.showMore")} onClick={() => void calls.fetchNextPage()} variant="outline">{t("page.showMore")}</Button>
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
