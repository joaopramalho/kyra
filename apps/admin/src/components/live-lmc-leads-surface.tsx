"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertCircle, Bot, CheckCircle2, ChevronLeft, ChevronRight, Clock3, Mail, Pause, Play, Send, ShieldAlert, UserRound } from "lucide-react";
import { FilterTabs } from "@/components/filter-tabs";
import { EmptyState, LoadError } from "@/components/load-error";
import { PageHeader } from "@/components/page-header";
import { useUrlState } from "@/lib/use-url-state";
import { SearchField } from "@/components/search-field";
import { StatusPill, type StatusTone } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { Textarea } from "@/components/ui/textarea";
import { VisitStatusBadge } from "@/components/visit-status";
import { selectActiveBusiness } from "@/lib/active-business";
import { formatDayHeading } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { isTenantCapabilityDisabled, isTerminalReadError, requestJson } from "@/lib/request-json";

type Business = { businessId: string; active: boolean; role: string };
type Lead = {
  id: string;
  name: string;
  email: string;
  subject: string;
  status: string;
  reason?: string | null;
  aiPaused: boolean;
  consentFollowups: boolean;
  followupCount: number;
  qualification: Record<string, string | null>;
  appointmentId: string | null;
  createdAt: string;
  updatedAt: string;
};
type Message = {
  id: string;
  direction: string;
  kind: string;
  body: string;
  status: string;
  createdAt: string;
};
type LeadEvent = { id: string; type: string; metadata: Record<string, unknown>; createdAt: string };
type Appointment = { id: string; startsAt: string; endsAt: string; timezone: string; status: string; calendarSyncState: string; serviceName: string; staffName: string };
type Detail = {
  lead: Lead;
  appointment: Appointment | null;
  messages: Message[];
  events: LeadEvent[];
  role: string;
  nextBefore: string | null;
};
const statuses = ["new", "qualifying", "qualified", "human_handoff", "booked", "declined", "opted_out", "suppressed"] as const;
const views = ["all", "needs_attention", "ai_active", "booked"] as const;
const tones: Record<string, StatusTone> = { new: "open", qualifying: "open", qualified: "open", human_handoff: "attention", booked: "success", suppressed: "danger" };
const canReply = (role: string) =>
  ["scheduler", "business_admin", "business_owner", "platform_admin"].includes(
    role,
  );

export function LiveLmcLeadsSurface() {
  const { t } = useTranslation("lmc");
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: ({ signal }) =>
      requestJson<{ businesses: Business[] }>("/api/businesses", { signal }),
  });
  const business = selectActiveBusiness(businesses.data?.businesses);
  if (businesses.isPending) return <div className="flex flex-col gap-6" role="status" aria-label={t("loading")}><Skeleton className="h-16 w-80 max-w-full" /><Skeleton className="h-96 rounded-xl" /></div>;
  if (businesses.isError || !business) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader description={t("description")} title={t("title")} />
        {businesses.isError
          ? <LoadError onRetry={() => void businesses.refetch()} retrying={businesses.isFetching} title={t("loadFailed")} />
          : <EmptyState title={t("noWorkspace")} />}
      </div>
    );
  }
  return <LeadWorkspace key={business.businessId} business={business} />;
}

function LeadWorkspace({ business }: { business: Business }) {
  const { t, i18n } = useTranslation("lmc");
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [view, setView] = useState<(typeof views)[number]>("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useUrlState("lead");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(term.trim()), term ? 250 : 0);
    return () => clearTimeout(timer);
  }, [term]);
  const agent = useQuery({
    queryKey: ["lmc-agent-status", business.businessId],
    queryFn: ({ signal }) => requestJson<{ enabled: boolean; providerMode: string }>(`/api/lmc/settings?businessId=${encodeURIComponent(business.businessId)}`, { signal }),
    retry: (failureCount, error) => !isTerminalReadError(error) && failureCount < 3,
    refetchInterval: (query) => isTerminalReadError(query.state.error) ? false : 30_000,
  });
  const list = useQuery({
    queryKey: ["lmc-leads", business.businessId, search, status, view, page],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ businessId: business.businessId, limit: "25", offset: String(page * 25), search });
      if (status !== "all") params.set("status", status);
      if (view !== "all") params.set("view", view);
      return requestJson<{ items: Lead[]; summary: Record<string, number>; aiActiveCount: number; hasNext: boolean; role: string }>(`/api/leads?${params}`, { signal });
    },
    retry: (failureCount, error) => !isTerminalReadError(error) && failureCount < 3,
    refetchInterval: (query) => isTerminalReadError(query.state.error) ? false : 10_000,
  });
  const summary = list.data?.summary ?? {};
  const disabled = isTenantCapabilityDisabled(list.error);
  const filtered = Boolean(search) || status !== "all" || view !== "all";
  const items = list.data?.items ?? [];
  const counts = { all: undefined, needs_attention: summary.human_handoff, ai_active: list.data?.aiActiveCount, booked: summary.booked };
  const clear = () => { setTerm(""); setSearch(""); setStatus("all"); setView("all"); setPage(0); };
  const nothing = <EmptyState action={filtered ? <Button onClick={clear} variant="outline">{t("clearFilters")}</Button> : undefined} title={t(filtered ? "noMatchesTitle" : "emptyTitle")}>{t(filtered ? "noMatches" : "empty")}</EmptyState>;
  return (
    <div className="ph-no-capture flex flex-1 flex-col gap-6">
      <PageHeader
        actions={<>
          <AgentStatus data={agent.data} error={agent.isError} t={t} />
          <Button className="max-sm:h-11" nativeButton={false} render={<Link href="/settings/email" />} variant="outline">{t("manageEmail")}</Button>
        </>}
        className={cn(selected && "max-lg:hidden")}
        description={t("description")}
        title={t("title")}
      />
      {disabled ? <EmptyState title={t("emailDisabled")} /> : <>
          <div className={cn("flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between", selected && "max-lg:hidden")}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <SearchField label={t("search")} onChange={(value) => { setTerm(value); setPage(0); }} value={term} />
              <NativeSelect aria-label={t("filterStatus")} className="w-full sm:w-48" onChange={(event) => { setStatus(event.target.value); setView("all"); setPage(0); }} value={status}>
                <NativeSelectOption value="all">{t("allStatuses")}</NativeSelectOption>
                {statuses.map((value) => <NativeSelectOption key={value} value={value}>{t(`statuses.${value}`)}</NativeSelectOption>)}
              </NativeSelect>
            </div>
            <FilterTabs
              label={t("quickViews")}
              onChange={(value) => { setView(value); setStatus("all"); setPage(0); }}
              options={views.map((value) => ({ value, label: t(`views.${value}`), count: counts[value], keepCount: value === "needs_attention" }))}
              value={view}
            />
          </div>
          {list.isError ? <LoadError onRetry={() => void list.refetch()} retrying={list.isFetching} title={t("loadFailed")} /> : null}
          {list.data && !items.length && !selected ? nothing
            : <div className="grid items-start gap-4 lg:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.7fr)]">
              <div aria-busy={list.isPlaceholderData} className={cn("flex min-w-0 flex-col gap-3 transition-opacity aria-busy:opacity-60", selected && "max-lg:hidden")}>
                {!list.data ? list.isError ? null : <Surface className="divide-y" role="status">{Array.from({ length: 5 }, (_, index) => <LeadRowSkeleton key={index} />)}</Surface>
                  : !items.length ? nothing
                  : <Surface><ul className="divide-y">{items.map((lead) => <li key={lead.id}><LeadListRow lead={lead} locale={i18n.language} onClick={() => setSelected(lead.id)} selected={selected === lead.id} /></li>)}</ul></Surface>}
                {page > 0 || list.data?.hasNext ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm text-muted-foreground tabular-nums">{t("pageCount", { from: page * 25 + 1, to: page * 25 + items.length })}</span>
                    <div className="flex gap-1">
                      <Button aria-label={t("previous")} disabled={page === 0 || list.isFetching} onClick={() => setPage((value) => Math.max(0, value - 1))} size="icon-lg" variant="outline"><ChevronLeft className="rtl:rotate-180" /></Button>
                      <Button aria-label={t("next")} disabled={!list.data?.hasNext || list.isFetching} onClick={() => setPage((value) => value + 1)} size="icon-lg" variant="outline"><ChevronRight className="rtl:rotate-180" /></Button>
                    </div>
                  </div>
                ) : null}
              </div>
              {selected ? <LeadConversation key={selected} business={business} id={selected} onBack={() => setSelected("")} /> : (
                <div className="flex min-h-96 flex-col items-center justify-center rounded-xl border border-dashed border-input p-8 text-center max-lg:hidden">
                  <Mail aria-hidden="true" className="size-6 text-muted-foreground" />
                  <p className="type-item-title mt-3">{t("selectLeadTitle")}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{t("selectLead")}</p>
                </div>
              )}
            </div>}
        </>}
    </div>
  );
}

function AgentStatus({ data, error, t }: { data: { enabled: boolean; providerMode: string } | undefined; error: boolean; t: (key: string) => string }) {
  return (
    <p className="me-2 flex items-center gap-2 text-sm" role="status">
      <span aria-hidden="true" className={cn("size-2 rounded-full", error || !data ? "bg-muted-foreground" : data.enabled ? "bg-success" : "bg-warning-bright")} />
      {error ? t("agentUnavailable") : !data ? t("agentLoading") : t(data.enabled ? "agentActive" : "agentPaused")}
      {data?.providerMode === "fake" ? <StatusPill tone="quiet">{t("demoMode")}</StatusPill> : null}
    </p>
  );
}

function EmailStatusPill({ status }: { status: string }) {
  const { t } = useTranslation("lmc");
  return <StatusPill tone={tones[status] ?? "quiet"}>{t("statuses." + status, { defaultValue: status })}</StatusPill>;
}

function LeadListRow({ lead, locale, selected, onClick }: { lead: Lead; locale: string; selected: boolean; onClick: () => void }) {
  const { t } = useTranslation("lmc");
  return (
    <button
      aria-label={lead.name || lead.email}
      aria-pressed={selected}
      className="flex w-full flex-col gap-1 px-4 py-3.5 text-start outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent"
      onClick={onClick}
      type="button"
    >
      <span className="flex w-full items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-[15px] font-medium">{lead.name || lead.email}</span>
        <time className="shrink-0 text-sm text-muted-foreground" dateTime={lead.updatedAt}>{formatDayHeading(lead.updatedAt, locale, undefined, "short")}</time>
      </span>
      <span className="line-clamp-2 text-sm break-words text-muted-foreground">{lead.subject || t("noSubject")}</span>
      <span className="mt-1 flex flex-wrap items-center gap-2">
        <EmailStatusPill status={lead.status} />
        {lead.aiPaused ? <StatusPill tone="quiet"><Pause aria-hidden="true" />{t("pausedShort")}</StatusPill> : null}
      </span>
    </button>
  );
}

function LeadRowSkeleton() {
  return <div className="flex flex-col gap-2 px-4 py-4"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3.5 w-4/5" /><Skeleton className="h-6 w-24 rounded-full" /></div>;
}

function LeadConversation({
  business,
  id,
  onBack,
}: {
  business: Business;
  id: string;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation("lmc");
  const client = useQueryClient();
  const [draft, setDraft] = useState("");
  const pending = useRef<{ requestId: string; text: string } | null>(null);
  const url = "/api/leads/" + encodeURIComponent(id);
  const workspace = "businessId=" + encodeURIComponent(business.businessId);
  const detail = useInfiniteQuery({
    queryKey: ["lmc-lead", business.businessId, id],
    initialPageParam: null as string | null,
    queryFn: ({ signal, pageParam }) =>
      requestJson<Detail>(
        url + "?" + workspace + (pageParam ? "&before=" + encodeURIComponent(pageParam) : ""),
        { signal },
      ),
    getNextPageParam: (page) => page.nextBefore ?? undefined,
    retry: (failureCount, error) => !isTerminalReadError(error) && failureCount < 3,
    refetchInterval: (query) => isTerminalReadError(query.state.error) ? false : 5_000,
  });
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["lmc-lead", business.businessId, id] }),
      client.invalidateQueries({ queryKey: ["lmc-leads", business.businessId] }),
    ]);
  };
  const send = useMutation({
    mutationFn: () => {
      if (!pending.current || pending.current.text !== draft.trim()) {
        pending.current = { requestId: crypto.randomUUID(), text: draft.trim() };
      }
      return requestJson(url + "/reply?" + workspace, {
        method: "POST",
        body: JSON.stringify(pending.current),
      });
    },
    onSuccess: async () => {
      setDraft("");
      pending.current = null;
      await refresh();
    },
  });
  const pause = useMutation({
    mutationFn: (paused: boolean) =>
      requestJson(url + "/automation?" + workspace, {
        method: "PATCH",
        body: JSON.stringify({ paused }),
      }),
    onSuccess: refresh,
  });

  const back = <Button aria-label={t("backToLeads")} className="lg:hidden" onClick={onBack} size="icon-lg" variant="ghost"><ChevronLeft className="rtl:rotate-180" /></Button>;
  const data = detail.data?.pages[0];
  if (detail.isError && (isTenantCapabilityDisabled(detail.error) || !data)) {
    return (
      <div className="flex flex-col items-start gap-3">
        {back}
        <div className="w-full">{isTenantCapabilityDisabled(detail.error)
          ? <EmptyState title={t("emailDisabled")} />
          : <LoadError onRetry={() => void detail.refetch()} retrying={detail.isFetching} title={t("conversationUnavailable")} />}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <Surface className="flex min-h-96 flex-col justify-end gap-4 p-6" role="status">
        <Skeleton className="h-16 w-3/5 rounded-xl" />
        <Skeleton className="h-20 w-3/4 self-end rounded-xl" />
        <Skeleton className="h-16 w-1/2 rounded-xl" />
      </Surface>
    );
  }

  const lead = data.lead;
  const allowed = canReply(data.role) && !["opted_out", "suppressed"].includes(lead.status);
  const messages = [
    ...new Map(
      detail.data!.pages.flatMap((page) => page.messages).map((message) => [message.id, message]),
    ).values(),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const events = data.events.filter((event) => event.type !== "email_received").slice(0, 20);
  const timeline = [
    ...messages.map((item) => ({ type: "message" as const, item, at: item.createdAt })),
    ...events.map((item) => ({ type: "event" as const, item, at: item.createdAt })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const facts = [
    { label: t("emailAddress"), value: lead.email },
    ...Object.entries(lead.qualification).filter(([, value]) => Boolean(value)).map(([key, value]) => ({ label: t("fields." + key, { defaultValue: key }), value: String(value) })),
    { label: t("createdAt"), value: new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(new Date(lead.createdAt)) },
    { label: t("followupsSent"), value: lead.followupCount.toLocaleString(i18n.language) },
    { label: t("followupConsent"), value: t(lead.consentFollowups ? "consentedShort" : "notConsentedShort") },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {detail.isError ? <LoadError onRetry={() => void detail.refetch()} retrying={detail.isFetching} title={t("conversationUnavailable")} /> : null}
      <Surface className="flex min-h-[32rem] flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b px-3 py-3 sm:px-5">
          {back}
          <div className="min-w-0 flex-1 basis-40">
            <h2 className="truncate text-[15px] font-medium">{lead.name || lead.email}</h2>
            <p className="line-clamp-1 text-sm break-words text-muted-foreground">{lead.subject || t("noSubject")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <EmailStatusPill status={lead.status} />
            <StatusPill tone="quiet"><Bot aria-hidden="true" />{t(lead.aiPaused ? "pausedShort" : "aiActiveShort")}</StatusPill>
            {allowed ? <Button className="max-sm:h-11" loading={pause.isPending} loadingLabel={t("saving")} onClick={() => pause.mutate(!lead.aiPaused)} variant="outline">{lead.aiPaused ? <Play data-icon="inline-start" /> : <Pause data-icon="inline-start" />}{t(lead.aiPaused ? "resume" : "pause")}</Button> : null}
          </div>
          {pause.isError ? <p className="w-full text-sm text-destructive" role="alert">{t("pauseFailed")}</p> : null}
        </header>
        {lead.status === "human_handoff" ? <p className="border-b bg-signal-soft px-4 py-2.5 text-sm sm:px-5"><span className="font-medium">{t("handoffNotice")}</span>{lead.reason ? <span className="ms-1">{t(`handoffReasons.${lead.reason}`, { defaultValue: t("handoffReasonUnknown") })}</span> : null}</p> : null}
        <div className="flex min-h-0 flex-1 flex-col">
          {detail.hasNextPage ? (
            <div className="border-b px-4 py-1 text-center">
              <Button loading={detail.isFetchingNextPage} loadingLabel={t("loading")} onClick={() => void detail.fetchNextPage()} variant="ghost">{t("earlier")}</Button>
            </div>
          ) : null}
          <ol aria-label={t("conversationHistory")} className="flex max-h-[60vh] min-h-64 flex-1 flex-col gap-4 overflow-y-auto px-4 py-5 sm:px-6">
            {timeline.length === 0 ? (
              <li className="m-auto max-w-xs py-10 text-center text-sm leading-6 text-muted-foreground">{t("noMessages")}</li>
            ) : timeline.map((entry) => entry.type === "message" ? (
              <MessageEntry key={"message:" + entry.item.id} item={entry.item} locale={i18n.language} />
            ) : (
              <EventEntry key={"event:" + entry.item.id} item={entry.item} locale={i18n.language} />
            ))}
          </ol>
          {allowed ? (
            <form className="border-t p-3 sm:p-5" onSubmit={(event) => { event.preventDefault(); if (draft.trim() && !send.isPending) send.mutate(); }}>
              {send.isError ? <p className="mb-2 text-sm text-destructive" role="alert">{t("sendFailed")}</p> : null}
              {send.isSuccess ? <p className="mb-2 text-sm text-muted-foreground" role="status">{t("queued")}</p> : null}
              <label className="sr-only" htmlFor={"lmc-human-reply-" + id}>{t("reply")}</label>
              <Textarea id={"lmc-human-reply-" + id} className="max-h-60 min-h-20 overflow-y-auto" maxLength={8000} placeholder={t("replyPlaceholder")} value={draft} disabled={send.isPending} onChange={(event) => { setDraft(event.target.value); send.reset(); }} />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">{t("replyHelp")}</p>
                <Button className="max-sm:h-11 max-sm:w-full" disabled={!draft.trim()} loading={send.isPending} loadingLabel={t("sending")} type="submit"><Send data-icon="inline-start" />{t("send")}</Button>
              </div>
            </form>
          ) : <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">{t("readOnlyConversation")}</p>}
        </div>
      </Surface>

      {data.appointment ? (
        <Surface className="flex flex-col gap-2 p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="type-item-title">{data.appointment.serviceName}</h3>
            <VisitStatusBadge status={data.appointment.status} />
          </div>
          <p className="text-sm text-muted-foreground">{t("appointmentLine", { time: new Intl.DateTimeFormat(i18n.language, { dateStyle: "full", timeStyle: "short", timeZone: data.appointment.timezone }).format(new Date(data.appointment.startsAt)), staff: data.appointment.staffName })}</p>
          <p className={cn("text-sm", data.appointment.calendarSyncState === "failed" ? "text-destructive" : "text-muted-foreground")}>{t(data.appointment.calendarSyncState === "failed" ? "calendarSync.failedHelp" : "calendarSync." + data.appointment.calendarSyncState, { defaultValue: t("calendarSync.pending") })}</p>
        </Surface>
      ) : lead.status === "booked" ? <p className="rounded-xl bg-signal-soft px-4 py-3 text-sm sm:px-5">{t("bookingRecordMissing")}</p> : null}

      <Surface className="p-4 sm:p-5">
        <h3 className="type-item-title">{t("leadProfile")}</h3>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {facts.map((fact) => <div className="min-w-0" key={fact.label}><dt className="text-[13px] text-muted-foreground">{fact.label}</dt><dd className="mt-0.5 text-sm font-medium break-words">{fact.value}</dd></div>)}
        </dl>
      </Surface>
    </div>
  );
}

function MessageEntry({ item, locale }: { item: Message; locale: string }) {
  const { t } = useTranslation("lmc");
  const own = item.direction === "assistant" || item.direction === "human";
  const owner = item.direction === "owner";
  const Sender = owner ? ShieldAlert : item.direction === "assistant" ? Bot : UserRound;
  const Delivery = item.status === "failed" ? AlertCircle : item.status === "sent" ? CheckCircle2 : Clock3;
  return (
    <li className={cn("flex flex-col gap-1", owner ? "items-center" : own ? "items-end" : "items-start")}>
      <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
        <Sender aria-hidden="true" className="size-3.5" />
        {t("directions." + item.direction, { defaultValue: t("directions.other") })}
        {item.kind === "followup" ? <span>· {t("followup")}</span> : null}
        <span aria-hidden="true">·</span>
        <time dateTime={item.createdAt}>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.createdAt))}</time>
      </p>
      <p className={cn("max-w-[min(85%,38rem)] rounded-xl px-4 py-2.5 text-[15px] leading-6 break-words whitespace-pre-wrap", owner ? "bg-signal-soft" : own ? "bg-accent text-accent-foreground" : "bg-muted")}>{item.body}</p>
      {item.direction === "lead" ? null : <p className={cn("flex items-center gap-1 text-[13px]", item.status === "failed" ? "text-destructive" : "text-muted-foreground")}><Delivery aria-hidden="true" className="size-3.5" />{t("delivery." + item.status, { defaultValue: item.status })}</p>}
    </li>
  );
}

function EventEntry({ item, locale }: { item: LeadEvent; locale: string }) {
  const { t } = useTranslation("lmc");
  const status = typeof item.metadata.status === "string" ? item.metadata.status : null;
  const warning = item.type === "outbound_reconciliation_required" || item.type === "prompt_injection_detected";
  return (
    <li className={cn("flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-[13px]", warning ? "text-foreground" : "text-muted-foreground")}>
      {warning ? <ShieldAlert aria-hidden="true" className="size-3.5 shrink-0 text-destructive" /> : null}
      <span>{t("events." + item.type, { defaultValue: t("events.updated") })}</span>
      {status ? <EmailStatusPill status={status} /> : null}
      <time dateTime={item.createdAt}>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(item.createdAt))}</time>
    </li>
  );
}
