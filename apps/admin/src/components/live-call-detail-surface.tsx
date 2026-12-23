"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarCheck2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CallOutcome } from "../../../../packages/domain/src/server/callOutcome";
import { CallRecordingPlayer } from "@/components/audio/call-recording-player";
import { CallResultBadge } from "@/components/call-row";
import { FollowUpCard } from "@/components/follow-up-card";
import { EmptyState, LoadError } from "@/components/load-error";
import { PhoneLink } from "@/components/phone-link";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { selectActiveBusiness } from "@/lib/active-business";
import { classifyCall, describeCall } from "@/lib/call-outcome";
import { formatCallDuration } from "@/lib/duration";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson, requestStatus } from "@/lib/request-json";
import { cn } from "@/lib/utils";

type Business = { businessId: string; active: boolean };
type Detail = {
  call: { id: string; status: string; disposition: string | null; startedAt: string; endedAt: string | null; providerDurationSeconds: number | null };
  contact: { id: string; name: string | null; phone: string | null; email: string | null; blockedAt: string | null } | null;
  outcome: string | null;
  result?: CallOutcome;
  timeline: Array<{ type: string; at: string | null; status: string }>;
  transcript: Array<{ id: string; sequence: number; speaker: string; text: string; createdAt: string }>;
  recording: { state: "available" | "pending" | "expired" | "missing" };
  appointments: Array<{ id: string; startsAt: string; endsAt: string; timezone: string; status: string; originCallId?: string | null; serviceName: string; staffName: string }>;
  followUpTasks: Array<{ id: string; kind?: string; title: string; body: string; status: string; createdAt: string }>;
};

export function LiveCallDetailSurface({ callId }: { callId: string }) {
  const { i18n, t } = useTranslation("calls");
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const businessId = selectActiveBusiness(businesses.data?.businesses)?.businessId;
  const detail = useQuery({
    queryKey: ["call", businessId, callId],
    queryFn: () => requestJson<Detail>(`/api/calls/${encodeURIComponent(callId)}?businessId=${encodeURIComponent(businessId!)}`),
    enabled: Boolean(businessId),
    retry: (count, error) => count < 1 && requestStatus(error) !== 404,
  });
  const recording = useQuery({
    queryKey: ["call-recording", callId],
    queryFn: () => requestJson<{ url: string }>(`/api/calls/${encodeURIComponent(callId)}/recording`),
    enabled: detail.data?.recording.state === "available",
  });

  if (businesses.isLoading || detail.isLoading) return <CallSkeleton />;
  if (!detail.data || !businessId) {
    const missing = requestStatus(detail.error) === 404;
    return (
      <div className="flex flex-col gap-6">
        <BackLink />
        {missing ? <EmptyState title={t("detail.notFound")}>{t("detail.notFoundDescription")}</EmptyState>
          : <LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : detail.refetch())} retrying={detail.isFetching} title={t("detail.loadFailed")} />}
      </div>
    );
  }

  const { call, contact } = detail.data;
  const phone = contact?.phone ? formatPhoneNumberDisplay(contact.phone, i18n.language) : null;
  const name = contact?.name ?? phone ?? t("detail.unknownCaller");
  const result = classifyCall({ ...call, outcome: detail.data.result });
  const summary = describeCall({ outcome: detail.data.result, disposition: call.disposition }, i18n.language, t);
  const duration = formatCallDuration(call.providerDurationSeconds, i18n.language);
  const started = new Intl.DateTimeFormat(i18n.language, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(call.startedAt));
  const openTasks = detail.data.followUpTasks.filter((item) => item.status === "open");
  const visits = detail.data.appointments;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-5">
        <BackLink />
        <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1 className="type-page-title ph-mask min-w-0 break-words">{name}</h1>
              <CallResultBadge result={result} />
              {contact?.blockedAt ? <Badge variant="destructive">{t("detail.blocking.badge")}</Badge> : null}
            </div>
            <p className="mt-1 text-[15px] text-muted-foreground">{duration ? t("detail.startedWithDuration", { started, duration }) : started}</p>
            {summary ? <p className="ph-mask mt-3 max-w-prose text-[17px] leading-7">{summary}</p> : null}
            {contact ? <p className="mt-3 text-[15px]">
              <Link className="rounded-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={`/contacts/${contact.id}`}>{t("detail.viewCustomer")}</Link>
            </p> : null}
          </div>
          {phone && contact?.phone ? <PhoneLink className="ph-mask max-sm:h-11" phone={contact.phone} variant={openTasks.length ? "outline" : "default"}>{phone}</PhoneLink> : null}
        </header>
      </div>

      {openTasks.length ? (
        <section aria-labelledby="call-follow-up" className="flex flex-col gap-3">
          <h2 className="type-section-title" id="call-follow-up">{t("detail.details.followUpTitle")}</h2>
          <Surface className="divide-y overflow-hidden">{openTasks.map((item) => <FollowUpCard businessId={businessId} item={{ ...item, kind: item.kind ?? "voice_message", callId }} key={item.id} linkToCall={false} />)}</Surface>
        </section>
      ) : null}

      {visits.length ? (
        <section aria-labelledby="call-visits" className="flex flex-col gap-3">
          <h2 className="type-section-title" id="call-visits">{t("detail.visits.title")}</h2>
          <Surface className="divide-y overflow-hidden">
            {visits.map((visit) => (
              <div className="flex items-start gap-3 px-4 py-4 sm:px-5" key={visit.id}>
                <CalendarCheck2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium">{visit.serviceName}</p>
                  <p className="text-sm text-muted-foreground">{t("detail.visits.when", { time: new Intl.DateTimeFormat(i18n.language, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: visit.timezone }).format(new Date(visit.startsAt)), staff: visit.staffName })}</p>
                </div>
                <Badge variant={visit.status.startsWith("cancel") ? "destructive" : "secondary"}>{t(`detail.visits.status.${visit.status}`, { defaultValue: visit.status })}</Badge>
              </div>
            ))}
          </Surface>
        </section>
      ) : null}

      <section aria-labelledby="call-recording" className="flex flex-col gap-3">
        <h2 className="type-section-title" id="call-recording">{t("detail.tabs.recording")}</h2>
        {recording.data?.url
          ? <Surface className="ph-no-capture p-3 sm:p-4"><CallRecordingPlayer className="p-0" downloadLabel={t("actions.download")} initialDurationSeconds={call.providerDurationSeconds ?? 0} pauseLabel={t("actions.pause")} playLabel={t("actions.play")} src={recording.data.url} /></Surface>
          : recording.isError ? <LoadError onRetry={() => void recording.refetch()} retrying={recording.isFetching} title={t("detail.recording.loadFailed")} />
          : recording.isLoading ? <Skeleton className="h-16 rounded-xl" />
          : <p className="text-[15px] text-muted-foreground">{t(detail.data.recording.state === "pending" ? "detail.recording.pending" : detail.data.recording.state === "expired" ? "detail.recording.expired" : "detail.recording.unavailable")}</p>}
      </section>

      <section aria-labelledby="call-transcript" className="flex flex-col gap-3">
        <h2 className="type-section-title" id="call-transcript">{t("detail.tabs.transcript")}</h2>
        {detail.data.transcript.length
          ? <Surface className="flex flex-col gap-3 p-4 sm:p-6">
              {detail.data.transcript.map((segment) => {
                const caller = segment.speaker === "caller" || segment.speaker === "user";
                return (
                  <div className={cn("flex flex-col gap-1", caller ? "items-start" : "items-end")} key={segment.id}>
                    <span className="text-sm text-muted-foreground">{t(caller ? "detail.transcript.caller" : "detail.transcript.assistant")}</span>
                    <p className={cn("ph-mask max-w-[min(85%,38rem)] rounded-xl px-4 py-2.5 text-[15px] leading-6 whitespace-pre-wrap", caller ? "bg-muted" : "bg-accent text-accent-foreground")}>{segment.text}</p>
                  </div>
                );
              })}
            </Surface>
          : <p className="text-[15px] text-muted-foreground">{t("detail.transcript.empty")}</p>}
      </section>

      {detail.data.timeline.length ? (
        <details className="group text-[15px]">
          <summary className="w-fit cursor-pointer rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("detail.events.title")}</summary>
          <ol className="mt-3 flex flex-col gap-2">
            {detail.data.timeline.map((event) => (
              <li className="flex flex-wrap gap-x-4 text-muted-foreground" key={`${event.type}-${event.at}`}>
                <time className="w-24 tabular-nums">{event.at ? new Intl.DateTimeFormat(i18n.language, { hour: "numeric", minute: "2-digit" }).format(new Date(event.at)) : "—"}</time>
                <span className={event.status === "failed" ? "text-destructive" : "text-foreground"}>{t(`detail.events.${event.type}`)}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </div>
  );
}

function BackLink() {
  const { t } = useTranslation("calls");
  return <Link className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" href="/calls"><ArrowLeft aria-hidden="true" className="size-4" />{t("detail.backToList")}</Link>;
}

function CallSkeleton() {
  return <div className="flex flex-col gap-8"><div className="flex flex-col gap-4"><Skeleton className="h-5 w-24" /><Skeleton className="h-9 w-64" /><Skeleton className="h-5 w-80 max-w-full" /></div><Skeleton className="h-32 rounded-xl" /><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-80 rounded-xl" /></div>;
}
