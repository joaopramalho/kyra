import Link from "next/link";
import { headers } from "next/headers";
import { Activity, AlertTriangle, ArrowRight, Building2, CheckCircle2, FlaskConical, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { getSuperAdminOverview, requireSuperAdminSession, SUPERADMIN_LIFECYCLES } from "@/lib/superadmin";

const lifecycleIcons = {
  draft: Activity,
  needs_connection: AlertTriangle,
  ready_for_test: FlaskConical,
  active: CheckCircle2,
  paused: Activity,
  error: AlertTriangle,
} as const;

export default async function SuperAdminOverviewPage() {
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const t = (key: string, values?: Record<string, string | number>) => translateInternal(locale, key, values);
  const session = await requireSuperAdminSession(new Headers(requestHeaders));
  const overview = await getSuperAdminOverview(session.user.id);
  const formatDateTime = (value: unknown) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(String(value)));
  const formatDate = (value: Date | string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(value));

  return (
    <div className="space-y-7 lg:space-y-9">
      <section className="relative overflow-hidden rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-28 size-80 rounded-full bg-primary/[0.07] blur-3xl" />
        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold tracking-wide text-primary">{t("overview.eyebrow")}</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">{t("overview.title")}</h1>
            <p className="mt-3 text-sm leading-6 text-muted-foreground sm:text-base">{t("overview.description")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-border bg-background px-4 text-sm font-medium transition-colors hover:bg-muted" href="/internal/clients">
              {t("overview.viewClients")} <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
            <Link className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90" href="/internal/clients/new">
              <Building2 className="size-4" aria-hidden="true" /> {t("overview.createClient")}
            </Link>
          </div>
        </div>
      </section>

      <section aria-label={t("overview.metrics.total")} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard icon={Users} label={t("overview.metrics.total")} value={overview.total} locale={locale} tone="text-sky-600 dark:text-sky-400" />
        <MetricCard icon={CheckCircle2} label={t("overview.metrics.active")} value={overview.counts.active} locale={locale} tone="text-emerald-600 dark:text-emerald-400" />
        <MetricCard icon={FlaskConical} label={t("overview.metrics.ready")} value={overview.counts.ready_for_test} locale={locale} tone="text-violet-600 dark:text-violet-400" />
        <MetricCard icon={AlertTriangle} label={t("overview.metrics.attention")} value={overview.needsAttention} locale={locale} tone="text-amber-600 dark:text-amber-400" />
      </section>

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card className="overflow-hidden">
          <CardHeader className="border-b border-border pb-5">
            <div className="flex items-start justify-between gap-4">
              <div><CardTitle>{t("overview.health.title")}</CardTitle><p className="mt-1.5 max-w-xl text-sm leading-5 text-muted-foreground">{t("overview.health.description")}</p></div>
              <Badge variant="outline">{t(`overview.health.${overview.operations.serviceStatus}`)}</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 pt-5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
              {(["healthy", "degraded", "offline", "starting", "unknown"] as const).map((status) => {
                const count = status === "unknown" ? (overview.operations.summary.unknown ? 1 : 0) : overview.operations.summary[status];
                const color = status === "healthy" ? "text-emerald-600 dark:text-emerald-400" : status === "degraded" ? "text-amber-600 dark:text-amber-400" : status === "offline" ? "text-destructive" : "text-muted-foreground";
                return <div className="rounded-xl border border-border bg-muted/20 p-3" key={status}><p className="text-xs text-muted-foreground">{t(`overview.health.${status}`)}</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{count}</p></div>;
              })}
            </div>
            {overview.operations.workers.length === 0 ? <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">{t(overview.operations.summary.unknown ? "overview.health.noWorkers" : "overview.health.noActiveWorkers")}</p> : (
              <div className="divide-y divide-border rounded-xl border border-border">
                {overview.operations.workers.slice(0, 6).map((worker) => {
                  const status = String(worker.health_status) as "healthy" | "degraded" | "offline" | "starting";
                  return <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" key={String(worker.worker_instance_id)}>
                    <div className="min-w-0"><p className="truncate text-sm font-medium">{String(worker.service)} · {String(worker.role)}</p><p className="mt-0.5 text-xs text-muted-foreground">{t("overview.health.heartbeat")}: {formatDateTime(worker.heartbeat_at)} · {t("overview.health.activeJobs")}: {String(worker.active_jobs)}</p></div>
                    <Badge variant={status === "healthy" ? "secondary" : status === "offline" ? "destructive" : "outline"}>{t(`overview.health.${status}`)}</Badge>
                  </div>;
                })}
              </div>
            )}
            {overview.operations.historicalWorkers.length > 0 && <details className="rounded-xl border border-border px-4 py-3 text-sm">
              <summary className="cursor-pointer font-medium">{t("overview.health.history")} ({overview.operations.historicalWorkers.length})</summary>
              <ul className="mt-2 divide-y divide-border">
                {overview.operations.historicalWorkers.slice(0, 12).map((worker) => <li key={String(worker.worker_instance_id)} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{String(worker.service)} · {formatDateTime(worker.heartbeat_at)}</span>
                  <Badge variant="outline">{t(worker.health_status === "retired" ? "overview.health.retired" : "overview.health.stopped")}</Badge>
                </li>)}
              </ul>
            </details>}
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader className="border-b border-border pb-5"><CardTitle>{t("overview.incidents.title")}</CardTitle><p className="mt-1.5 text-sm leading-5 text-muted-foreground">{t("overview.incidents.description")}</p></CardHeader>
          <CardContent className="pt-2">
            {overview.incidents.data.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{t("overview.incidents.empty")}</p> : <div className="divide-y divide-border">
              {overview.incidents.data.slice(0, 6).map((incident) => <div className="py-4" key={incident.id}>
                <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="text-sm font-semibold">{incident.category.replaceAll("_", " ")}</p><p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{incident.description}</p></div><Badge variant={incident.severity === "critical" || incident.severity === "error" ? "destructive" : "outline"}>{incident.severity}</Badge></div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"><span>{incident.businessId ? t("overview.incidents.tenant", { id: incident.businessId.slice(0, 8) }) : t("overview.incidents.platform")}</span><span>{t("overview.incidents.occurrences", { count: incident.occurrenceCount })}</span><span>{formatDateTime(incident.lastSeenAt)}</span>{incident.businessId ? <Link className="font-medium text-primary hover:underline" href={`/internal/clients/${incident.businessId}`}>{t("overview.incidents.viewClient")}</Link> : null}</div>
              </div>)}
            </div>}
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader className="border-b border-border pb-5"><CardTitle>{t("overview.lifecycle.title")}</CardTitle><p className="mt-1.5 text-sm text-muted-foreground">{t("overview.lifecycle.description")}</p></CardHeader>
          <CardContent className="grid gap-2.5 pt-5 sm:grid-cols-2">
            {SUPERADMIN_LIFECYCLES.map((state) => { const Icon = lifecycleIcons[state]; return <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/10 p-3" key={state}><div className="flex min-w-0 items-center gap-2.5"><span className={`flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted ${state === "error" ? "text-destructive" : "text-muted-foreground"}`}><Icon className="size-4" aria-hidden="true" /></span><span className="truncate text-sm font-medium">{t(`overview.lifecycle.${state}`)}</span></div><Badge variant="secondary" className="tabular-nums">{overview.counts[state]}</Badge></div>; })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b border-border pb-5"><div className="flex items-center justify-between gap-3"><CardTitle>{t("overview.recent.title")}</CardTitle><Link className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline" href="/internal/clients">{t("overview.viewClients")} <ArrowRight className="size-4" aria-hidden="true" /></Link></div></CardHeader>
          <CardContent className="divide-y divide-border pt-1">
            {overview.recent.length === 0 ? <div className="flex flex-col items-center py-10 text-center"><span className="flex size-11 items-center justify-center rounded-full bg-muted"><Activity className="size-5 text-muted-foreground" /></span><p className="mt-3 text-sm font-medium">{t("overview.recent.emptyTitle")}</p><p className="mt-1 text-sm text-muted-foreground">{t("overview.recent.emptyDescription")}</p></div> : overview.recent.map((client) => (
              <div className="flex items-center justify-between gap-4 py-3.5" key={client.id}>
                <div className="flex min-w-0 items-center gap-3"><span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted"><Building2 className="size-4 text-muted-foreground" /></span><div className="min-w-0"><Link className="block truncate text-sm font-semibold hover:underline" href={`/internal/clients/${client.id}`}>{client.name}</Link><p className="truncate text-xs text-muted-foreground">{client.ownerEmail ?? t("overview.recent.ownerUnknown")}</p></div></div>
                <div className="shrink-0 text-right"><Badge variant="outline">{t(`overview.lifecycle.${client.lifecycle}`)}</Badge><p className="mt-1 text-xs text-muted-foreground">{t("overview.recent.updated", { date: formatDate(client.updatedAt) })}</p></div>
              </div>
            ))}
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader className="border-b border-border pb-5"><div className="flex items-start justify-between gap-4"><div><CardTitle>{t("overview.deliveries.title")}</CardTitle><p className="mt-1.5 text-sm text-muted-foreground">{t("overview.deliveries.description")}</p></div><Badge variant="outline">{overview.alertDeliveries.length}</Badge></div></CardHeader>
        <CardContent className="divide-y divide-border pt-1">
          {overview.alertDeliveries.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t("overview.deliveries.empty")}</p> : overview.alertDeliveries.slice(0, 5).map((delivery) => <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" key={delivery.id}><div className="min-w-0"><p className="text-sm font-medium">{delivery.eventType.replaceAll("_", " ")}</p><p className="text-xs text-muted-foreground">{delivery.businessId ? t("overview.incidents.tenant", { id: delivery.businessId.slice(0, 8) }) : t("overview.incidents.platform")} · {t("overview.deliveries.attempts", { count: delivery.attemptCount })} · {formatDateTime(delivery.updatedAt)}</p></div><Badge variant={delivery.status === "sent" ? "secondary" : delivery.status === "failed" ? "destructive" : "outline"}>{t(`overview.deliveries.${delivery.status === "sent" ? "sent" : delivery.status === "failed" ? "failed" : "pending"}`)}</Badge></div>)}
        </CardContent>
      </Card>
    </div>
  );
}

function MetricCard({ icon: Icon, label, value, locale, tone }: { icon: typeof Users; label: string; value: number; locale: string; tone: string }) {
  return <Card className="gap-4 py-5"><CardHeader className="flex-row items-center justify-between"><CardTitle className="text-sm text-muted-foreground">{label}</CardTitle><span className={`flex size-9 items-center justify-center rounded-xl bg-muted ${tone}`}><Icon className="size-4" aria-hidden="true" /></span></CardHeader><CardContent className="text-3xl font-semibold tracking-tight tabular-nums">{value.toLocaleString(locale)}</CardContent></Card>;
}
