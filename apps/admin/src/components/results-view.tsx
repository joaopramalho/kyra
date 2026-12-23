"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { DashboardLoadError, useDashboardSummary } from "@/components/live-overview-surface";
import { PageHeader } from "@/components/page-header";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { formatDateTime } from "@/lib/locale";
import { compareVoice, type Metric } from "./overview-model";
import { ImpactReport, ProblemCalls } from "./overview-reports";

const OverviewCallChart = dynamic(() => import("./overview-call-chart").then((module) => module.OverviewCallChart), {
  loading: () => <Skeleton className="h-[280px] rounded-xl" />,
  ssr: false,
});

const metrics: Metric[] = ["calls", "booked", "rate", "hours"];

/** What the receptionist brought in: activity first, then money. */
export function ResultsView({ pilotMode }: { pilotMode: boolean }) {
  const { t, i18n } = useTranslation("dashboard");
  const [days, setDays] = useState(30);
  const [selected, setSelected] = useState<Metric>("calls");
  const summary = useDashboardSummary(pilotMode, days);
  const data = summary.data;
  const width = days > 30 ? 7 : 1;
  const voice = compareVoice(data?.voiceDays ?? [], days, width);
  const format = (metric: Metric, value: number | null) => value === null ? "—" : value.toLocaleString(i18n.language, {
    maximumFractionDigits: 1, style: metric === "rate" ? "percent" : "decimal",
  });
  const chart = voice.points.map(({ offset, now, before }) => ({
    name: formatDateTime(new Date(Date.parse(data?.periodStart ?? "1970-01-01") + offset * 86_400_000).toISOString(), i18n.language, { month: "short", day: "numeric", timeZone: "UTC" }),
    total: now[selected], prior: before[selected],
  }));

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        actions={
          <NativeSelect aria-label={t("home.live.period")} onChange={(event) => setDays(Number(event.target.value))} value={days}>
            {[7, 30, 90].map((count) => <NativeSelectOption key={count} value={count}>{t("home.live.days", { count })}</NativeSelectOption>)}
          </NativeSelect>
        }
        description={t("results.description")}
        title={t("results.title")}
      />
      {!data ? (summary.isLoading ? <><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-80 rounded-xl" /></>
        : <DashboardLoadError error={summary.error} retry={() => void summary.refetch()} retrying={summary.isFetching} />) : <>
        <Surface className="overflow-hidden">
          <div className="grid grid-cols-2 lg:grid-cols-4">
            {metrics.map((metric) => (
              <button
                aria-pressed={metric === selected}
                className="flex min-w-0 flex-col gap-1 border-b p-4 text-start outline-none odd:border-r hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent transition-colors aria-pressed:shadow-[inset_0_-3px_var(--primary)] lg:not-last:border-r lg:p-5"
                key={metric} onClick={() => setSelected(metric)} type="button"
              >
                <span className="text-sm">{t(`home.live.${metric}`)}</span>
                <strong className="font-heading text-4xl leading-none font-semibold tracking-[-0.04em] tabular-nums">{format(metric, voice.current[metric])}</strong>
                <span className="text-sm text-muted-foreground">{t("home.live.compare", { value: format(metric, voice.previous[metric]) })}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-3 p-4 sm:p-5">
            <h2 className="type-item-title">{t(width === 7 ? "results.chartWeekly" : "results.chartDaily", { metric: t(`home.live.${selected}`) })}</h2>
            <OverviewCallChart current={t("home.live.now")} data={chart} format={(value) => format(selected, value)} previous={t("home.live.before")} />
            {selected === "rate" ? <p className="text-sm text-muted-foreground">{t("home.live.definition")}</p> : null}
          </div>
        </Surface>
        <ImpactReport booked={voice.current.booked} businessId={data.businessId} days={days} key={`${data.businessId}-${days}`} pilotMode={pilotMode} />
        <ProblemCalls failures={data.failures ?? []} total={voice.current.failed} />
      </>}
    </div>
  );
}
