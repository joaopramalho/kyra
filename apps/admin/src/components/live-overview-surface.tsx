"use client";

import { usePageTitle } from "@/lib/use-page-title";
import Link from "next/link";
import { useContext, useEffect, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PhoneCall } from "lucide-react";

import { CallRow, type CallSummary } from "@/components/call-row";
import { DashboardActivationCard } from "@/components/dashboard-activation-card";
import { FollowUpCard, type FollowUp } from "@/components/follow-up-card";
import { StatusPanel, type PhoneState } from "@/components/home/status-panel";
import { UpcomingVisits, type UpcomingVisit } from "@/components/home/upcoming-visits";
import { EmptyState } from "@/components/load-error";
import { ResultsView } from "@/components/results-view";
import { ProblemCalls } from "@/components/overview-reports";
import { PageHeader } from "@/components/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { PilotDashboardContext } from "@/lib/pilot-dashboard-context";
import { subscribeRealtimeQuery } from "@/lib/realtime-query";
import { isTerminalReadError, requestJson, requestStatus } from "@/lib/request-json";
import { getTestCallStarter, startTestCall, subscribeTestCallStarter } from "@/lib/test-call-launcher";
import { compareVoice, type CallFailure, type VoiceDay } from "./overview-model";

export type DashboardSummary = {
  businessId: string;
  capabilities?: { voice: boolean; email: boolean; sms: boolean };
  phone?: PhoneState | null;
  kpis: { appointments: { total: number } };
  liveCalls?: number;
  voiceDays?: VoiceDay[];
  failures?: CallFailure[];
  periodStart?: string;
  recentCalls: CallSummary[];
  actionRequired: Array<FollowUp & { conversationId?: string }>;
  upcoming: UpcomingVisit[];
};

const HOME_DAYS = 30;

export function useDashboardSummary(pilotMode: boolean, days: number) {
  const { businessId } = useContext(PilotDashboardContext);
  const base = pilotMode ? ["dashboard", businessId] : ["dashboard"];
  return useQuery({
    queryKey: days === HOME_DAYS ? base : [...base, days],
    enabled: !pilotMode || Boolean(businessId),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ ...(businessId ? { businessId } : {}), ...(days === HOME_DAYS ? {} : { days: String(days) }) }).toString();
      return requestJson<DashboardSummary>(`/api/dashboard${params ? `?${params}` : ""}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]) });
    },
    networkMode: "always",
    retry: (failureCount, error) => failureCount < 1 && !isTerminalReadError(error),
    refetchOnWindowFocus: (query) => pilotMode && !isTerminalReadError(query.state.error),
    refetchInterval: (query) => pilotMode && !isTerminalReadError(query.state.error) ? 30_000 : false,
  });
}

export function DashboardLoadError({ error, retry, retrying }: { error: unknown; retry?: (() => void) | undefined; retrying: boolean }) {
  const { t } = useTranslation("dashboard");
  const expired = requestStatus(error) === 401;
  return (
    <Alert variant="destructive">
      <AlertTitle>{t("home.loadError.title")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span>{t(expired ? "home.loadError.sessionExpired" : "home.loadError.description")}</span>
        {expired ? <Button nativeButton={false} render={<Link href="/login" />} variant="outline">{t("home.loadError.signIn")}</Button>
          : retry ? <Button loading={retrying} loadingLabel={t("home.loadError.retrying")} onClick={retry} variant="outline">{t("home.loadError.retry")}</Button> : null}
      </AlertDescription>
    </Alert>
  );
}

export function LiveOverviewSurface({ pilotMode = false }: { pilotMode?: boolean } = {}) {
  const view = useSearchParams()?.get("view");
  if (view === "impact") return <ResultsView pilotMode={pilotMode} />;
  if (view === "health") return <ProblemsView pilotMode={pilotMode} />;
  return <HomeView pilotMode={pilotMode} />;
}

function ProblemsView({ pilotMode }: { pilotMode: boolean }) {
  const { t } = useTranslation("dashboard");
  const summary = useDashboardSummary(pilotMode, HOME_DAYS);
  const data = summary.data;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader description={t("home.live.days", { count: HOME_DAYS })} title={t("home.live.health")} />
      {data ? <ProblemCalls failures={data.failures ?? []} total={compareVoice(data.voiceDays ?? [], HOME_DAYS).current.failed} />
        : summary.isLoading ? <Skeleton className="h-64 rounded-xl" />
        : <DashboardLoadError error={summary.error} retry={() => void summary.refetch()} retrying={summary.isFetching} />}
    </div>
  );
}

function HomeView({ pilotMode }: { pilotMode: boolean }) {
  const { t } = useTranslation("dashboard");
  usePageTitle(t("home.title"));
  const queryClient = useQueryClient();
  const { businessId: pilotBusinessId } = useContext(PilotDashboardContext);
  const canTest = useSyncExternalStore(subscribeTestCallStarter, () => getTestCallStarter() !== null, () => false);
  const summary = useDashboardSummary(pilotMode, HOME_DAYS);
  const data = summary.data;
  const businessId = data?.businessId;

  useEffect(() => {
    // The realtime endpoint is intentionally outside the pilot allowlist.
    if (pilotMode || !businessId) return;
    return subscribeRealtimeQuery(queryClient, businessId, ["dashboard"], ["call.started", "call.updated", "call.completed", "message.upserted", "appointment.updated"]);
  }, [businessId, pilotMode, queryClient]);

  const failed = (pilotMode && !pilotBusinessId) || (summary.isError && (!data || isTerminalReadError(summary.error)));
  if (failed) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={t("home.title")} />
        <DashboardLoadError error={summary.error} retry={!pilotMode || pilotBusinessId ? () => void summary.refetch() : undefined} retrying={summary.isFetching} />
      </div>
    );
  }
  if (!data) return <HomeSkeleton />;

  const showVoice = !pilotMode || data.capabilities?.voice === true;
  const voice = compareVoice(data.voiceDays ?? [], HOME_DAYS).current;
  const tasks = data.actionRequired;
  const canTestCall = !pilotMode && canTest;

  return (
    <div className="flex flex-col gap-8">
      {showVoice && data.phone
        ? <StatusPanel
            {...(canTestCall ? { actions: <Button className="border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white" onClick={() => startTestCall()} variant="outline"><PhoneCall />{t("home.live.test")}</Button> } : {})}
            businessId={data.businessId} booked={voice.booked} calls={voice.calls} days={HOME_DAYS} failed={voice.failed}
            lastCallAt={data.recentCalls[0]?.startedAt ?? null} liveCalls={data.liveCalls ?? 0} phone={data.phone}
          />
        : <PageHeader description={showVoice ? undefined : t("home.visitsLast30", { count: data.kpis.appointments.total })} title={t("home.title")} />}
      {!pilotMode ? <DashboardActivationCard businessId={businessId} /> : null}

      <section aria-labelledby="needs-you" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="type-section-title" id="needs-you">{t("home.actionRequired.title")}</h2>
          {tasks.length ? <p className="text-sm text-muted-foreground">{t("home.actionRequired.count", { count: tasks.length })}</p> : null}
        </div>
        {tasks.length
          ? <Surface className="divide-y overflow-hidden">{tasks.map((item) => <FollowUpCard businessId={data.businessId} item={item} key={item.id} />)}</Surface>
          : <EmptyState title={t("home.actionRequired.emptyTitle")}>{t("home.actionRequired.emptyDescription")}</EmptyState>}
      </section>

      <div className={showVoice ? "grid items-start gap-8 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]" : "grid items-start gap-8"}>
        {showVoice ? (
          <section aria-labelledby="recent-calls" className="flex min-w-0 flex-col gap-3 max-xl:order-2">
            <SectionHeading href="/calls" id="recent-calls" link={t("home.recentCalls.all")} title={t("home.recentCalls.title")} />
            {data.recentCalls.length
              ? <Surface className="divide-y overflow-hidden">{data.recentCalls.map((call) => <CallRow call={call} key={call.id} timeFormat={{ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }} />)}</Surface>
              : <EmptyState title={t("home.recentCalls.emptyTitle")}>{t("home.recentCalls.emptyDescription")}</EmptyState>}
          </section>
        ) : null}
        <section aria-labelledby="next-visits" className="flex min-w-0 flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionHeading id="next-visits" title={t("home.upcoming.title")} />
            {showVoice ? <Button nativeButton={false} render={<Link href="/appointments" />} size="sm" variant="outline">{t("home.upcoming.manage")}</Button> : null}
          </div>
          {data.upcoming.length
            ? <UpcomingVisits visits={data.upcoming} />
            : <EmptyState title={t("home.upcoming.emptyTitle")}>{t("home.upcoming.emptyDescription")}</EmptyState>}
        </section>
      </div>
    </div>
  );
}

function SectionHeading({ id, title, href, link }: { id: string; title: string; href?: string; link?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <h2 className="type-section-title" id={id}>{title}</h2>
      {href ? <Link className="relative before:absolute before:-inset-x-1 before:-inset-y-3 rounded-sm text-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href={href}>{link}</Link> : null}
    </div>
  );
}

function HomeSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div aria-label={t("home.loadError.retrying")} className="flex flex-col gap-8" role="status">
      <Skeleton className="h-52 rounded-xl" />
      <Skeleton className="h-40 rounded-xl" />
      <div className="grid gap-8 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"><Skeleton className="h-80 rounded-xl" /><Skeleton className="h-60 rounded-xl" /></div>
    </div>
  );
}
