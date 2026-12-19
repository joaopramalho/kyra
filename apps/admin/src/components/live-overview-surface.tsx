"use client";

import { subscribeRealtimeQuery } from "@/lib/realtime-query";

import { Skeleton } from "@/components/ui/skeleton";

import { formatPhoneNumberDisplay } from "@/lib/phone";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { getTestCallStarter, startTestCall, subscribeTestCallStarter } from "@/lib/test-call-launcher";
import { compareVoice, type CallFailure, type Metric, type VoiceDay } from "./overview-model";
import { HealthReport, ImpactReport } from "./overview-reports";
import { getFollowUpDisplayTitle, isUrgentFollowUpValue, parseFollowUpTaskBody } from "@/lib/follow-up-task";
import { useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { motion } from "framer-motion";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AudioLines,
  AlertCircle,
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  PhoneCall,
  UserRound,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { DashboardActivationCard } from "@/components/dashboard-activation-card";
import { PilotDashboardContext } from "@/lib/pilot-dashboard-context";
import { ChartBlockSkeleton, MetricCardGridSkeleton } from "@/components/loading-skeletons";
import {
  Item,
  ItemActions,
  ItemHeader,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Surface } from "@/components/ui/surface";
import { formatDateTime } from "@/lib/locale";
import { isTerminalReadError, requestJson, requestStatus } from "@/lib/request-json";

const OverviewCallChart = dynamic(() => import("./overview-call-chart").then((module) => module.OverviewCallChart), {
  loading: () => <div className="h-[350px] animate-pulse rounded-xl bg-muted" />,
  ssr: false,
});

type DashboardSummary = {
  businessId: string;
  capabilities?: { voice: boolean; email: boolean; sms: boolean };
  kpis: {
    calls: { total: number; deltaPercent: number };
    messages: { total: number; deltaPercent: number };
    appointments: { total: number; deltaPercent: number };
    averageDuration: { totalSeconds: number; deltaSeconds: number };
  };
  liveCalls?: number;
  voiceDays?: VoiceDay[];
  failures?: CallFailure[];
  periodStart?: string;
  monthlyCalls: Array<{ monthStart: string; total: number }>;
  recentCalls: Array<{
    id: string;
    startedAt: string;
    status: string;
    durationSeconds: number;
    contactName: string | null;
    contactPhone: string | null;
  }>;
  actionRequired: Array<{
    id: string;
    kind: string;
    title: string;
    body: string;
    createdAt: string;
    conversationId?: string;
    callId?: string | null;
  }>;
  upcoming: Array<{
    id: string;
    startsAt: string;
    timezone: string;
    status: string;
    sourceChannel: string;
    contactName: string | null;
    serviceName: string | null;
    staffName: string | null;
  }>;
};

function getSummary(businessId: string | undefined, signal: AbortSignal, days: number): Promise<DashboardSummary> {
  const endpoint = businessId ? `/api/dashboard?businessId=${encodeURIComponent(businessId)}` : "/api/dashboard";
  const url = days === 30 ? endpoint : endpoint + (businessId ? "&" : "?") + "days=" + days;
  return requestJson<DashboardSummary>(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
}

function initials(value: string | null): string {
  if (!value) return "AI";
  return value
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function LiveOverviewSurface({ pilotMode = false }: { pilotMode?: boolean } = {}) {
  const { i18n, t } = useTranslation("dashboard");
  const { t: tNav } = useTranslation("nav");
  const queryClient = useQueryClient();
  const { businessId: pilotBusinessId, userName } = useContext(PilotDashboardContext);
  const view = useSearchParams()?.get("view");
  const [period, setPeriod] = useState(30);
  const [width, setWidth] = useState(1);
  const [selected, setSelected] = useState<Metric>("calls");
  const days = view === "impact" ? 30 : period;
  const canTest = useSyncExternalStore(
    subscribeTestCallStarter,
    () => getTestCallStarter() !== null,
    () => false,
  );
  const key = pilotMode ? ["dashboard", pilotBusinessId] : ["dashboard"];
  const summary = useQuery({
    queryKey: days === 30 ? key : [...key, days],
    enabled: !pilotMode || Boolean(pilotBusinessId),
    queryFn: ({ signal }) => getSummary(pilotBusinessId, signal, days),
    networkMode: "always",
    retry: (failureCount, error) => failureCount < 1 && !isTerminalReadError(error),
    refetchOnWindowFocus: (query) => pilotMode && !isTerminalReadError(query.state.error),
    refetchInterval: (query) => (pilotMode && !isTerminalReadError(query.state.error) ? 30_000 : false),
  });
  const businessId = summary.data?.businessId;
  const numbers = useQuery({
    queryKey: ["phone-numbers", businessId],
    enabled: !pilotMode && !!businessId && !summary.isError,
    queryFn: () =>
      requestJson<{
        phoneNumbers: Array<{ e164: string; status: string; voiceEnabled: boolean; reclaimScheduledAt: string | null }>;
      }>(`/api/phone-numbers?businessId=${encodeURIComponent(businessId!)}`),
    retry: false,
  });
  const line =
    !pilotMode &&
    numbers.data?.phoneNumbers?.find(
      (number) => number.voiceEnabled && number.status === "active" && !number.reclaimScheduledAt,
    );
  const sessionExpired = requestStatus(summary.error) === 401;
  const loadFailed =
    (pilotMode && !pilotBusinessId) || (summary.isError && (!summary.data || isTerminalReadError(summary.error)));
  const showVoice = !pilotMode || summary.data?.capabilities?.voice === true;

  useEffect(() => {
    // The realtime endpoint is intentionally outside the pilot allowlist.
    if (pilotMode || !businessId) return;
    return subscribeRealtimeQuery(
      queryClient,
      businessId,
      ["dashboard"],
      ["call.started", "call.updated", "call.completed", "message.upserted", "appointment.updated"],
    );
  }, [businessId, pilotMode, queryClient]);

  const data = summary.data;
  const voice = compareVoice(data?.voiceDays ?? [], days, width);
  const format = (key: Metric, value: number | null) =>
    value === null
      ? "—"
      : value.toLocaleString(i18n.language, {
          maximumFractionDigits: 1,
          style: key === "rate" ? "percent" : "decimal",
        });
  const health = showVoice && view === "health";
  const impact = showVoice && view === "impact";
  const metrics: Metric[] = ["calls", "booked", "hours", "rate"];
  const [expanded, setExpanded] = useState(false);
  const [today, setToday] = useState("");
  useEffect(() => {
    setToday(new Date().toLocaleDateString(i18n.language, { dateStyle: "full" }));
  }, [i18n.language]);
  const periodControl = (
    <label className="lmc-period">
      <CalendarDays size={16} />
      <select
        aria-label={t("home.live.period")}
        value={days}
        onChange={(e) => setPeriod(Number(e.target.value))}
        className="rounded-xl border border-input bg-background px-3 py-2 text-sm"
      >
        {[7, 30, 90].map((n) => (
          <option key={n} value={n}>
            {t("home.live.days", { count: n })}
          </option>
        ))}
      </select>
    </label>
  );
  const chart = voice.points.map(({ offset, now, before }) => ({
    name: formatDateTime(
      new Date(Date.parse(data?.periodStart ?? "1970-01-01") + offset * 86400000).toISOString(),
      i18n.language,
      { month: "short", day: "numeric", timeZone: "UTC" },
    ),
    total: now[selected],
    prior: before[selected],
  }));

  const peak = chart.reduce<(typeof chart)[number] | undefined>(
    (best, row) => ((row.total ?? 0) > (best?.total ?? 0) ? row : best),
    undefined,
  );
  const last = data?.recentCalls[0];
  return (
    <div className="lmc-overview">
      <PageHeader
        description={!health && !impact ? today : null}
        title={
          !health && !impact && userName && !userName.includes("@")
            ? t("home.live.welcome", { name: userName.trim().split(/\s+/)[0] })
            : t(health ? "home.live.health" : impact ? "home.live.impact" : "home.title")
        }
        actions={showVoice && !impact && !loadFailed && periodControl}
      />
      <div className="lmc-sections">
        {!pilotMode && !loadFailed && !health && !impact && <DashboardActivationCard businessId={businessId} />}
        {loadFailed ? (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>{t("home.loadError.title")}</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{t(sessionExpired ? "home.loadError.sessionExpired" : "home.loadError.description")}</span>
              {sessionExpired ? (
                <Button variant="outline" nativeButton={false} render={<Link href="/login" />}>
                  {t("home.loadError.signIn")}
                </Button>
              ) : (
                (!pilotMode || pilotBusinessId) && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      void summary.refetch();
                    }}
                    loading={summary.isFetching}
                    loadingLabel={t("home.loadError.retrying")}
                  >
                    {t("home.loadError.retry")}
                  </Button>
                )
              )}
            </AlertDescription>
          </Alert>
        ) : null}
        {!loadFailed ? (
          <>
            {summary.isLoading ? (
              <>
                <MetricCardGridSkeleton count={4} />
                <OverviewChartSkeleton />
              </>
            ) : (
              data &&
              (health ? (
                <HealthReport calls={voice.current.calls} failures={data.failures ?? []} total={voice.current.failed} />
              ) : impact ? (
                <ImpactReport
                  key={data.businessId}
                  businessId={data.businessId}
                  booked={voice.current.booked}
                  pilotMode={pilotMode}
                />
              ) : (
                <>
                  {showVoice && (
                    <section className="lmc-agent">
                      <svg className="lmc-silk" viewBox="0 0 800 140" preserveAspectRatio="none" aria-hidden="true">
                        {Array.from({ length: 54 }, (_, i) => {
                          const n = i / 53;
                          return (
                            <path
                              key={i}
                              fill="none"
                              stroke={i < 24 ? "var(--primary)" : "white"}
                              opacity={0.26 + Math.sin(n * Math.PI) * 0.32}
                              d={`M0 ${100 + n * 98} C200 ${8 + n * 190} 270 ${200 - n * 235} 414 ${93 - n * 49} S590 ${-91 + n * 345} 805 ${36 - n * 85}`}
                            />
                          );
                        })}
                        {Array.from({ length: 26 }, (_, i) => (
                          <path
                            key={i}
                            stroke="white"
                            opacity=".35"
                            strokeWidth=".8"
                            fill="none"
                            d={`M60 130 Q235 ${-80 + i * 6} 440 ${116 - i * 3} T815 ${70 - i * 3}`}
                          />
                        ))}
                      </svg>
                      <span className="lmc-orb">
                        <AudioLines size={29} />
                      </span>
                      <div className="lmc-identity">
                        <h2>
                          {t("home.live.agent")}
                          {line && <small className="lmc-active">{t("home.live.line")}</small>}
                        </h2>
                        <p>
                          {line && <b className="ph-mask">{formatPhoneNumberDisplay(line.e164, i18n.language)} · </b>}
                          {t("home.live.ongoing", { count: data.liveCalls ?? 0 })}
                          {last && (
                            <span>
                              {" "}
                              · {t("home.live.last")}{" "}
                              {formatDateTime(last.startedAt, i18n.language, {
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                              })}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="lmc-agent-actions" data-warning={!!voice.current.failed}>
                        <Button variant="outline" nativeButton={false} render={<Link href="/?view=health" />}>
                          <Activity className={voice.current.failed ? "text-destructive" : "text-primary"} />
                          {voice.current.failed
                            ? t("home.live.incidents", { count: voice.current.failed })
                            : t("home.live.health")}
                        </Button>
                        {!pilotMode && canTest && (
                          <Button onClick={() => startTestCall()}>
                            <PhoneCall />
                            {t("home.live.test")}
                          </Button>
                        )}
                      </div>
                    </section>
                  )}
                  {showVoice && data.voiceDays ? (
                    <Surface className="lmc-metrics">
                      {metrics.map((metric) => {
                        const current = voice.current[metric],
                          previous = voice.previous[metric];
                        const delta =
                          current === null || previous === null || (previous === 0 && metric !== "rate")
                            ? null
                            : metric === "rate"
                              ? current - previous
                              : (current - previous) / previous;
                        return (
                          <button
                            key={metric}
                            type="button"
                            aria-pressed={metric === selected}
                            onClick={() => setSelected(metric)}
                          >
                            <span>{t(`home.live.${metric}`)}</span>
                            <strong>{format(metric, current)}</strong>
                            <small>
                              {delta === null ? (
                                t("home.live.compare", { value: format(metric, previous) })
                              ) : (
                                <>
                                  <b data-negative={delta < 0}>
                                    {metric === "rate"
                                      ? (delta * 100).toLocaleString(i18n.language, {
                                          signDisplay: "exceptZero",
                                          maximumFractionDigits: 1,
                                        }) + " pp"
                                      : delta.toLocaleString(i18n.language, {
                                          style: "percent",
                                          signDisplay: "exceptZero",
                                          maximumFractionDigits: 1,
                                        })}
                                  </b>{" "}
                                  {t("home.live.prior", { count: days })}
                                </>
                              )}
                            </small>
                          </button>
                        );
                      })}
                    </Surface>
                  ) : (
                    <Card>
                      <CardHeader>
                        <CardTitle>
                          {t(showVoice ? "home.metrics.calls.title" : "home.metrics.appointments.title")}
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        {(showVoice ? data.kpis.calls.total : data.kpis.appointments.total).toLocaleString(i18n.language)}
                      </CardContent>
                    </Card>
                  )}
                  <div className={showVoice ? "lmc-board" : "lmc-board lmc-compact"}>
                    {showVoice && (
                      <Card className="lmc-plot">
                        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                          <CardTitle>
                            {t(
                              data.voiceDays
                                ? selected === "calls"
                                  ? "home.live.volume"
                                  : `home.live.${selected}`
                                : "home.chart.title",
                            )}
                          </CardTitle>
                          {data.voiceDays && (
                            <select
                              aria-label={t("home.live.chart")}
                              className="rounded-xl border border-input bg-background px-3 py-2 text-xs"
                              value={width}
                              onChange={(e) => setWidth(+e.target.value)}
                            >
                              <option value={1}>{t("home.live.daily")}</option>
                              <option value={7}>{t("home.live.weekly")}</option>
                            </select>
                          )}
                        </CardHeader>
                        <CardContent className="ps-2">
                          <OverviewCallChart
                            current={t("home.live.now")}
                            previous={t("home.live.before")}
                            format={(v) => format(selected, v)}
                            data={
                              data.voiceDays
                                ? chart
                                : data.monthlyCalls.map((item) => ({
                                    name: formatDateTime(item.monthStart, i18n.language, {
                                      month: "short",
                                      timeZone: "UTC",
                                    }),
                                    total: item.total,
                                  }))
                            }
                          />
                          {selected === "rate" && (
                            <p className="px-4 text-xs text-muted-foreground">{t("home.live.definition")}</p>
                          )}
                        </CardContent>
                        {data.voiceDays && (
                          <div className="lmc-insight">
                            <AudioLines size={15} />
                            {peak
                              ? t("home.live.peak", { day: peak.name, value: format(selected, peak.total) })
                              : t("home.live.noVoice")}
                          </div>
                        )}
                      </Card>
                    )}
                    <motion.section
                      animate={{ opacity: 1, y: 0 }}
                      initial={{ opacity: 0, y: 10 }}
                      transition={{ delay: 0.05, duration: 0.2, ease: "easeOut" }}
                      className="lmc-tasks"
                    >
                      <div className="flex items-center justify-between gap-4 px-1">
                        <h2 className="type-section-title" id="follow-ups">
                          {t("home.actionRequired.title")}
                        </h2>
                        {summary.isLoading ? (
                          <Skeleton className="h-6 w-12 rounded-full" />
                        ) : (
                          <Badge className="rounded-full px-2.5" variant="outline">
                            {(summary.data?.actionRequired.length ?? 0).toLocaleString(i18n.language)}
                          </Badge>
                        )}
                        {data.actionRequired.length > 3 && (
                          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                            {expanded ? "−" : t("home.live.all")}
                          </button>
                        )}
                      </div>
                      {summary.isLoading ? (
                        <ActionRequiredSkeleton />
                      ) : summary.data?.actionRequired.length ? (
                        <Card className="border-border/70">
                          <CardContent>
                            <ItemGroup>
                              {summary.data!.actionRequired.slice(0, expanded ? undefined : 3).map((item, index) => (
                                <motion.div
                                  animate={{ opacity: 1, y: 0 }}
                                  initial={{ opacity: 0, y: 8 }}
                                  key={item.id}
                                  transition={{ delay: 0.08 + index * 0.03, duration: 0.18, ease: "easeOut" }}
                                >
                                  {(() => {
                                    const details = parseFollowUpTaskBody(item.body);
                                    const displayTitle = getActionDisplayTitle(item, t);
                                    const destination =
                                      (item.kind === "voice_message" || item.kind === "appointment_request") && item.callId
                                        ? {
                                            pathname: `/calls/${encodeURIComponent(String(item.callId))}`,
                                          }
                                        : null;

                                    return (
                                      <Item className="ph-mask px-1 py-1" size="sm" variant="default">
                                        <ItemMedia className="size-9 rounded-full bg-muted/70" variant="icon">
                                          {getActionKindIcon(item.kind)}
                                        </ItemMedia>
                                        <ItemContent className="min-w-0">
                                          <ItemHeader className="flex-col items-start gap-2 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-x-3 sm:gap-y-2">
                                            <div className="min-w-0 flex-1">
                                              {destination ? (
                                                <ItemTitle className="w-full min-w-0 max-w-full items-start">
                                                  <Link
                                                    className="inline-flex min-w-0 max-w-full items-start gap-1 transition-colors hover:text-primary"
                                                    href={destination}
                                                  >
                                                    <span className="min-w-0 overflow-hidden line-clamp-2">
                                                      {displayTitle}
                                                    </span>
                                                    <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                                                  </Link>
                                                </ItemTitle>
                                              ) : (
                                                <ItemTitle className="w-full min-w-0 max-w-full line-clamp-2">
                                                  {displayTitle}
                                                </ItemTitle>
                                              )}
                                            </div>
                                            <ItemActions className="hidden w-auto shrink-0 justify-end self-start sm:flex">
                                              <Badge variant="secondary">{getActionKindLabel(item.kind, t)}</Badge>
                                              {isUrgentFollowUpValue(details.urgency) ? (
                                                <Badge variant="destructive">{t("home.actionRequired.urgent")}</Badge>
                                              ) : null}
                                            </ItemActions>
                                          </ItemHeader>
                                          {details.callbackPhone ? (
                                            <ItemDescription>{details.callbackPhone}</ItemDescription>
                                          ) : null}
                                          <ItemFooter className="flex-wrap gap-2 text-xs text-muted-foreground">
                                            <span>
                                              {formatDateTime(item.createdAt, i18n.language, {
                                                dateStyle: "medium",
                                                timeStyle: "short",
                                              })}
                                            </span>
                                            <span className="flex items-center gap-2 sm:hidden">
                                              <Badge variant="secondary">{getActionKindLabel(item.kind, t)}</Badge>
                                              {isUrgentFollowUpValue(details.urgency) ? (
                                                <Badge variant="destructive">{t("home.actionRequired.urgent")}</Badge>
                                              ) : null}
                                            </span>
                                          </ItemFooter>
                                        </ItemContent>
                                      </Item>
                                    );
                                  })()}
                                  {index < Math.min(expanded ? Infinity : 3, summary.data!.actionRequired.length) - 1 ? (
                                    <Separator className="mt-4" />
                                  ) : null}
                                </motion.div>
                              ))}
                            </ItemGroup>
                          </CardContent>
                        </Card>
                      ) : (
                        <div className="rounded-xl border border-dashed p-12 text-center xl:flex xl:flex-1 xl:flex-col xl:items-center xl:justify-center">
                          <p className="type-empty-title">{t("home.actionRequired.emptyTitle")}</p>
                          <p className="type-empty-description mt-2">{t("home.actionRequired.emptyDescription")}</p>
                        </div>
                      )}
                    </motion.section>
                    {showVoice && (
                      <section className="lmc-list">
                        <div>
                          <h2>{t("home.recentCalls.title")}</h2>
                          <Button
                            nativeButton={false}
                            aria-label={tNav("items.calls")}
                            render={<Link href="/calls" />}
                            variant="ghost"
                          >
                            {t("home.live.all")}
                          </Button>
                        </div>
                        {!data.recentCalls.length && <p>{t("home.live.noCalls")}</p>}
                        {data.recentCalls.map((call) => (
                          <Link className="lmc-record ph-mask" href={`/calls/${encodeURIComponent(call.id)}`} key={call.id}>
                            <span className="lmc-initials">{initials(call.contactName)}</span>
                            <strong>
                              {call.contactName ??
                                (call.contactPhone && formatPhoneNumberDisplay(call.contactPhone, i18n.language)) ??
                                t("home.recentCalls.unknownCaller")}
                            </strong>
                            <span className="lmc-state">{call.status.replaceAll("_", " ")}</span>
                            <span>
                              {Math.floor(call.durationSeconds / 60)}m {call.durationSeconds % 60}s
                            </span>
                            <time dateTime={call.startedAt}>
                              {formatDateTime(call.startedAt, i18n.language, {
                                month: "short",
                                day: "numeric",
                                hour: "numeric",
                                minute: "2-digit",
                              })}
                            </time>
                          </Link>
                        ))}
                      </section>
                    )}
                    <section className="lmc-list lmc-visits">
                      <div>
                        <h2>{t("home.upcoming.title")}</h2>
                        {showVoice && (
                          <Button
                            nativeButton={false}
                            aria-label={tNav("items.appointments")}
                            render={<Link href="/appointments" />}
                            variant="ghost"
                          >
                            {t("home.live.all")}
                          </Button>
                        )}
                      </div>
                      {!data.upcoming.length && (
                        <p>
                          {t("home.upcoming.emptyTitle")} · {t("home.upcoming.emptyDescription")}
                        </p>
                      )}
                      {data.upcoming.slice(0, 4).map((appointment) => {
                        const body = (
                          <>
                            <time dateTime={appointment.startsAt}>
                              {formatDateTime(appointment.startsAt, i18n.language, {
                                hour: "numeric",
                                minute: "2-digit",
                                timeZone: appointment.timezone,
                              })}
                            </time>
                            <span>
                              <strong>{appointment.contactName ?? t("home.upcoming.unknownContact")}</strong>
                              <small>
                                {appointment.serviceName ?? t("home.upcoming.unknownService")} ·{" "}
                                {formatDateTime(appointment.startsAt, i18n.language, {
                                  month: "short",
                                  day: "numeric",
                                  timeZone: appointment.timezone,
                                })}
                              </small>
                              <span className="sr-only">
                                <span>{getAppointmentStatusLabel(appointment.status, t)}</span>
                                <span>{getAppointmentSourceLabel(appointment.sourceChannel, t)}</span>
                              </span>
                            </span>
                          </>
                        );
                        return showVoice ? (
                          <Link
                            className="lmc-record ph-mask"
                            key={appointment.id}
                            href={`/appointments?id=${encodeURIComponent(appointment.id)}`}
                          >
                            {body}
                            <ChevronRight size={16} />
                          </Link>
                        ) : (
                          <article className="lmc-record ph-mask" key={appointment.id}>
                            {body}
                          </article>
                        );
                      })}
                    </section>
                  </div>
                  {showVoice && (
                    <Surface className="lmc-pulse">
                      <Link href="/?view=health">
                        <Activity />
                        {t("home.live.health")}
                        <ArrowUpRight />
                      </Link>
                      <Link href="/?view=impact">
                        <AudioLines />
                        {t("home.live.impact")}
                        <ArrowUpRight />
                      </Link>
                      {!pilotMode && (
                        <Link href="/settings/plan">
                          <CalendarDays />
                          {t("home.live.plan")}
                          <ArrowUpRight />
                        </Link>
                      )}
                    </Surface>
                  )}
                </>
              ))
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}

function ActionRequiredSkeleton() {
  return (
    <Card className="border-border/70">
      <CardContent>
        <ItemGroup>
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index}>
              <Item className="ph-mask px-1 py-1" size="sm" variant="default">
                <ItemMedia className="size-9 rounded-full bg-muted/70" variant="icon">
                  <Skeleton className="size-4 rounded-full" />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-4/5" />
                    <Skeleton className="h-3 w-1/2" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </ItemContent>
              </Item>
              {index < 2 ? <Separator className="mt-4" /> : null}
            </div>
          ))}
        </ItemGroup>
      </CardContent>
    </Card>
  );
}

function OverviewChartSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-7">
      <ChartBlockSkeleton height={350} />
      <Surface className="p-6 lg:col-span-3">
        <div className="space-y-2">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="mt-6 flex flex-col gap-6">
          {Array.from({ length: 4 }).map((_, index) => (
            <div className="flex items-center gap-4" key={index}>
              <Skeleton className="size-9 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-24" />
              </div>
              <Skeleton className="h-4 w-12" />
            </div>
          ))}
        </div>
      </Surface>
    </div>
  );
}

function getActionKindLabel(
  kind: DashboardSummary["actionRequired"][number]["kind"],
  t: ReturnType<typeof useTranslation<"dashboard">>["t"],
): string {
  if (kind === "voice_message") {
    return t("home.actionRequired.kinds.voice_message");
  }

  if (kind === "appointment_request") {
    return t("home.actionRequired.kinds.appointment_request");
  }

  if (kind === "human_handoff") {
    return t("home.actionRequired.kinds.human_handoff");
  }

  return t("home.actionRequired.kinds.other");
}

function getActionKindIcon(kind: DashboardSummary["actionRequired"][number]["kind"]): ReactNode {
  if (kind === "voice_message" || kind === "appointment_request") {
    return <PhoneCall className="size-4 text-muted-foreground" />;
  }

  if (kind === "human_handoff") {
    return <UserRound className="size-4 text-muted-foreground" />;
  }

  return <AlertCircle className="size-4 text-muted-foreground" />;
}

function getAppointmentStatusLabel(status: string, t: ReturnType<typeof useTranslation<"dashboard">>["t"]): string {
  if (status === "booked") {
    return t("home.upcoming.status.booked");
  }

  if (status === "confirmed") {
    return t("home.upcoming.status.confirmed");
  }

  return status;
}

function getAppointmentSourceLabel(sourceChannel: string, t: ReturnType<typeof useTranslation<"dashboard">>["t"]): string {
  if (sourceChannel === "voice") {
    return t("home.upcoming.source.voice");
  }

  if (sourceChannel === "sms") {
    return t("home.upcoming.source.sms");
  }

  if (sourceChannel === "dashboard") {
    return t("home.upcoming.source.dashboard");
  }

  return sourceChannel;
}

function getActionDisplayTitle(
  item: DashboardSummary["actionRequired"][number],
  t: ReturnType<typeof useTranslation<"dashboard">>["t"],
): string {
  return getFollowUpDisplayTitle({
    title: item.title,
    kind: item.kind,
    body: item.body,
    formatWithContact: (message, name) =>
      t("home.actionRequired.titleWithContact", {
        message,
        name,
      }),
  });
}
