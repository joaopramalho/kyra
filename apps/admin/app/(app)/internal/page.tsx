import Link from "next/link";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, Plus } from "lucide-react";
import { listManagedClientBoard, listManagedOperationalAlertDeliveries, listManagedOperationalIncidents, listManagedWorkerHealth } from "@lobbystack/domain";

import { LocalTime } from "@/components/operator/local-time";
import { ProblemList } from "@/components/operator/problem-list";
import { WaitingClient } from "@/components/operator/waiting-client";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status-pill";
import { buttonVariants } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { getAppDatabase } from "@/lib/api-helpers";
import { clientHref, sortBoard, type BoardClient } from "@/lib/client-board";
import { translateInternal } from "@/lib/internal-translations";
import { localeFromRequestHeaders } from "@/lib/locale-request";
import { requireSuperAdminSession } from "@/lib/superadmin";
import { cn } from "@/lib/utils";

const LIST_LENGTH = 8;

export default async function SuperAdminOverviewPage() {
  const requestHeaders = await headers();
  const { locale } = localeFromRequestHeaders(requestHeaders);
  const t = (key: string, values?: Record<string, string | number>) => translateInternal(locale, key, values);
  const session = await requireSuperAdminSession(new Headers(requestHeaders));
  const context = { db: getAppDatabase().db }, actor = { actorUserId: session.user.id };
  const [clients, workers, open, deliveries] = await Promise.all([
    listManagedClientBoard(context, actor),
    listManagedWorkerHealth(context, actor),
    listManagedOperationalIncidents(context, { ...actor, status: "open", limit: 50 }),
    listManagedOperationalAlertDeliveries(context, { ...actor, limit: 10 }),
  ]);
  const board = sortBoard(clients, "attention");
  const number = new Intl.NumberFormat(locale);
  const names = new Map(clients.map((client) => [client.id, client.name]));
  const rank = (severity: string) => ["critical", "error", "warning"].indexOf(severity) >>> 0;
  const problems = open.data.toSorted((a, b) => rank(a.severity) - rank(b.severity))
    .map(({ id, category, severity, description, status, occurrenceCount, lastSeenAt, businessId }) => ({ id, category, severity, description, status, occurrenceCount, lastSeenAt, client: businessId ? { id: businessId, name: names.get(businessId) ?? businessId.slice(0, 8) } : null }));
  const live = clients.filter((client) => client.status === "active").length;
  const costMissing = clients.reduce((sum, client) => sum + client.costMissing, 0);
  const service = workers.serviceStatus;

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        actions={<>
          <Link className={buttonVariants({ variant: "outline" })} href="/internal/clients">{t("home.allClients")}</Link>
          <Link className={buttonVariants()} href="/internal/clients/new"><Plus data-icon="inline-start" />{t("board.create")}</Link>
        </>}
        description={t("home.description")}
        title={t("home.title")}
      />

      <div className={cn("flex items-center gap-2.5 text-sm", service === "healthy" ? "text-muted-foreground" : service === "offline" ? "rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 font-medium text-destructive" : "rounded-xl border border-warning-bright/40 bg-warning-bright/10 px-4 py-3 font-medium")} role="status">
        {service === "healthy" ? <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-success" /> : <CircleAlert aria-hidden="true" className="size-4 shrink-0" />}
        {t(`home.service.${service}`)}
      </div>

      <section aria-label={t("home.stats")}>
        <Surface>
          <dl className="grid grid-cols-2 gap-px bg-border lg:grid-cols-4">
            <Stat hint={t("home.statOf", { total: clients.length })} label={t("home.stat.live")} value={number.format(live)} />
            <Stat label={t("home.stat.calls")} value={number.format(clients.reduce((sum, client) => sum + client.callsUsed, 0))} />
            <Stat label={t("home.stat.minutes")} value={number.format(clients.reduce((sum, client) => sum + client.minutesUsed, 0))} />
            <Stat hint={costMissing ? t("home.costPartial", { count: costMissing }) : undefined} label={t("home.stat.cost")} value={new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(clients.reduce((sum, client) => sum + (client.costUsd ?? 0), 0))} />
          </dl>
        </Surface>
      </section>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Waiting clients={board.filter((client) => client.waitingOn === "operator")} empty={t("home.you.empty")} href="/internal/clients?view=operator" more={(count) => t("home.more", { count })} title={t("home.you.title")} />
        <Waiting clients={board.filter((client) => client.waitingOn === "client")} empty={t("home.client.empty")} href="/internal/clients?view=client" more={(count) => t("home.more", { count })} title={t("home.client.title")} />
      </div>

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="type-section-title">{t("home.problems.title")}</h2>
          {problems.length ? <p className="mt-1 text-sm text-muted-foreground">{t("home.problems.description")}</p> : null}
        </div>
        <Surface>{problems.length ? <ProblemList problems={problems} showClient /> : <p className="px-5 py-6 text-sm text-muted-foreground">{t("home.problems.empty")}</p>}</Surface>
      </section>

      <details className="text-sm">
        <summary className="w-fit cursor-pointer font-medium">{t("home.service.details")}</summary>
        <div className="mt-3 grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
          <Surface className="divide-y">
            {[...workers.workers, ...workers.historicalWorkers.slice(0, 5)].map((worker) => (
              <div className="flex items-center justify-between gap-4 px-5 py-3" key={String(worker.worker_instance_id)}>
                <div><p className="font-medium">{String(worker.service)}</p><p className="text-muted-foreground">{t("home.service.lastSeen")} <LocalTime value={new Date(String(worker.heartbeat_at))} /> · {t("home.service.jobs", { count: Number(worker.active_jobs) })}</p></div>
                <StatusPill tone={worker.health_status === "offline" ? "danger" : "quiet"}>{t(`home.service.state.${String(worker.health_status)}`)}</StatusPill>
              </div>
            ))}
            {workers.workers.length + workers.historicalWorkers.length === 0 ? <p className="px-5 py-4 text-muted-foreground">{t("home.service.unknown")}</p> : null}
          </Surface>
          <Surface className="divide-y">
            <h3 className="px-5 py-3 font-medium">{t("home.alerts.title")}</h3>
            {deliveries.length === 0 ? <p className="px-5 py-4 text-muted-foreground">{t("home.alerts.empty")}</p> : deliveries.map((delivery) => (
              <div className="flex items-center justify-between gap-4 px-5 py-3" key={delivery.id}>
                <div className="min-w-0"><p className="truncate">{t(`home.alerts.${delivery.eventType === "recovery" ? "recovery" : "opened"}`)}, {delivery.businessId ? names.get(delivery.businessId) ?? t("common.unknown") : t("problem.platform")}</p><p className="text-muted-foreground"><LocalTime value={delivery.updatedAt} /></p></div>
                <StatusPill tone={delivery.status === "failed" ? "danger" : "quiet"}>{t(`home.alerts.${delivery.status === "sent" ? "sent" : delivery.status === "failed" ? "failed" : "pending"}`)}</StatusPill>
              </div>
            ))}
          </Surface>
        </div>
      </details>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string | undefined }) {
  return <div className="flex flex-col gap-1 bg-card px-5 py-4"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-heading text-3xl font-semibold tracking-tight tabular-nums">{value}</dd>{hint ? <dd className="text-sm text-muted-foreground">{hint}</dd> : null}</div>;
}

function Waiting({ title, empty, clients, href, more }: { title: ReactNode; empty: string; clients: BoardClient[]; href: string; more: (count: number) => string }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="type-section-title flex items-baseline gap-2">{title}<span className="text-base font-normal text-muted-foreground tabular-nums">{clients.length}</span></h2>
      <Surface>
        {clients.length ? <ul className="divide-y">{clients.slice(0, LIST_LENGTH).map((client) => <WaitingClient client={client} href={clientHref(client)} key={client.id} />)}</ul> : <p className="px-5 py-6 text-sm text-muted-foreground">{empty}</p>}
        {clients.length > LIST_LENGTH ? <Link className="block border-t px-5 py-3 text-sm font-medium hover:bg-muted/50" href={href}>{more(clients.length - LIST_LENGTH)}</Link> : null}
      </Surface>
    </section>
  );
}
