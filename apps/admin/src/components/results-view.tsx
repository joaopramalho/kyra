"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { DashboardLoadError, useDashboardSummary } from "@/components/live-overview-surface";
import { PageHeader } from "@/components/page-header";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { BladeMeter } from "@/components/voice/blade-meter";
import { formatDateTime } from "@/lib/locale";
import { compareVoice, type Metric } from "./overview-model";
import { ImpactReport, ProblemCalls } from "./overview-reports";

const OverviewCallChart = dynamic(() => import("./overview-call-chart").then((module) => module.OverviewCallChart), {
  loading: () => <Skeleton className="h-[280px] rounded-xl bg-white/5" />,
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
      {!data ? (summary.isLoading ? <><Skeleton className="h-[34rem] rounded-2xl" /></>
        : <DashboardLoadError error={summary.error} retry={() => void summary.refetch()} retrying={summary.isFetching} />) : <>
        <section className="voice-stage overflow-hidden rounded-2xl">
          <div className="grid items-end gap-x-10 gap-y-5 p-5 sm:p-8 lg:grid-cols-2">
            <h2 className="font-heading text-[clamp(1.75rem,4.2vw,2.75rem)] leading-[1.05] font-semibold tracking-[-0.04em] text-balance">
              {voice.current.calls ? t("results.headline", { count: voice.current.calls, booked: voice.current.booked.toLocaleString(i18n.language) }) : t("results.none", { days })}
            </h2>
            <BladeMeter share={voice.current.rate ?? 0} />
          </div>
          <div className="grid grid-cols-2 border-y border-white/10 lg:grid-cols-4">
            {metrics.map((metric) => (
              <button
                aria-pressed={metric === selected}
                className="flex min-w-0 flex-col gap-1.5 border-white/10 p-4 text-start outline-none transition-[background-color,box-shadow] duration-200 not-last:odd:border-r hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset aria-pressed:bg-white/[0.07] aria-pressed:shadow-[inset_0_-3px_var(--electric)] max-lg:nth-[-n+2]:border-b sm:px-8 lg:not-last:border-r lg:py-5"
                key={metric} onClick={() => setSelected(metric)} type="button"
              >
                <span className="text-sm text-stage-muted">{t(`home.live.${metric}`)}</span>
                <strong className="font-heading text-3xl leading-none font-semibold tracking-[-0.04em] tabular-nums sm:text-4xl">{format(metric, voice.current[metric])}</strong>
                <span className="text-sm text-stage-muted">{t("home.live.compare", { value: format(metric, voice.previous[metric]) })}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 p-5 sm:px-8 sm:py-6">
            <h3 className="text-[15px] font-semibold text-stage-foreground">{t(width === 7 ? "results.chartWeekly" : "results.chartDaily", { metric: t(`home.live.${selected}`) })}</h3>
            <OverviewCallChart current={t("home.live.now")} data={chart} format={(value) => format(selected, value)} previous={t("home.live.before")} />
            {selected === "rate" ? <p className="text-sm text-stage-muted">{t("home.live.definition")}</p> : null}
          </div>
        </section>
        <ImpactReport booked={voice.current.booked} businessId={data.businessId} days={days} key={`${data.businessId}-${days}`} pilotMode={pilotMode} />
        <ProblemCalls failures={data.failures ?? []} total={voice.current.failed} />
      </>}
    </div>
  );
}
