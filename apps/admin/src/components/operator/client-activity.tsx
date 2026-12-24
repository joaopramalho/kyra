import type { ManagedClientWorkspace } from "@lobbystack/domain";

import { StatusPill } from "@/components/status-pill";
import { Surface } from "@/components/ui/surface";
import { classifyCall } from "@/lib/call-outcome";
import { formatCallDuration } from "@/lib/duration";
import { translateInternal } from "@/lib/internal-translations";
import type { SupportedLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";
import { LocalTime } from "./local-time";
import { ProblemList } from "./problem-list";

type ServiceState = "working" | "problem" | "untested" | "missing";

/** What has actually been recorded for each service this client depends on. */
export function connectedServices(workspace: Pick<ManagedClientWorkspace, "readiness" | "recentCalls" | "diagnostics">, input: { phoneAssigned: boolean; serviceStatus: string }): Record<"phone" | "calendar" | "email" | "billing" | "worker", ServiceState> {
  const { readiness, recentCalls, diagnostics } = workspace;
  const results = recentCalls.map((call) => classifyCall({ status: call.status, disposition: call.disposition, endedAt: call.endedAt?.toISOString() ?? null }));
  const newest = (dates: Array<Date | null>) => Math.max(0, ...dates.map((date) => date?.getTime() ?? 0));
  const emailFailed = newest(diagnostics.recentFailures.filter((failure) => failure.kind === "send" || failure.kind === "process").map((failure) => failure.updatedAt));
  const emailSent = newest(diagnostics.recentEmailDeliveries.filter((delivery) => delivery.status === "sent").map((delivery) => delivery.updatedAt));
  const subscription = diagnostics.billing.subscriptionState ?? "";
  return {
    phone: !input.phoneAssigned ? "missing" : results.length && results.every((result) => result === "failed") ? "problem" : results.some((result) => !["failed", "blocked", "live"].includes(result)) ? "working" : "untested",
    calendar: !readiness.checks.calendarSelected ? "missing" : readiness.checks.calendarFresh ? "working" : readiness.calendar?.status === "syncing" && !readiness.calendar.error ? "untested" : "problem",
    email: emailFailed > emailSent ? "problem" : emailSent ? "working" : readiness.checks.senderConfigured ? "untested" : "missing",
    billing: !diagnostics.billing.associated ? "missing" : ["past_due", "unpaid"].includes(subscription) ? "problem" : ["active", "trialing"].includes(subscription) ? "working" : "untested",
    worker: input.serviceStatus === "healthy" ? "working" : ["starting", "unknown"].includes(input.serviceStatus) ? "untested" : "problem",
  };
}

export function ClientActivity({ workspace, phoneAssigned, serviceStatus, locale }: { workspace: ManagedClientWorkspace; phoneAssigned: boolean; serviceStatus: string; locale: SupportedLocale }) {
  const t = (key: string, values?: Record<string, string | number>) => translateInternal(locale, key, values);
  const services = connectedServices(workspace, { phoneAssigned, serviceStatus });
  const action = (name: string) => {
    const key = `activity.action.${name.replaceAll(".", "_")}`, text = t(key);
    return text === key ? t("activity.action.other") : text;
  };
  return (
    <div className="flex flex-col gap-8">
      <Block title={t("activity.problems")}>{workspace.incidents.length ? <ProblemList problems={workspace.incidents} /> : <Empty>{t("activity.noProblems")}</Empty>}</Block>
      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-2">
        <Block description={t("activity.callsDescription")} title={t("activity.calls")}>
          {workspace.recentCalls.length ? <ul className="divide-y">{workspace.recentCalls.map((call) => {
            const outcome = classifyCall({ status: call.status, disposition: call.disposition, endedAt: call.endedAt?.toISOString() ?? null });
            const length = formatCallDuration(call.durationSeconds, locale);
            return (
              <li className="flex items-center justify-between gap-4 px-5 py-3 text-sm" key={call.id}>
                <div><p className="font-medium"><LocalTime value={call.startedAt} /></p><p className="text-muted-foreground">{length ?? t("activity.noDuration")}</p></div>
                <StatusPill tone={outcome === "failed" ? "danger" : outcome === "booked" ? "success" : "quiet"}>{t(`activity.outcome.${outcome}`)}</StatusPill>
              </li>
            );
          })}</ul> : <Empty>{t("activity.noCalls")}</Empty>}
        </Block>
        <div className="flex flex-col gap-8">
          <Block description={t("activity.serviceDescription")} title={t("activity.service")}>
            <dl className="divide-y">{(Object.entries(services) as Array<[keyof typeof services, ServiceState]>).map(([name, state]) => (
              <div className="flex items-center justify-between gap-4 px-5 py-3 text-sm" key={name}>
                <dt>{t(`activity.serviceName.${name}`)}</dt>
                <dd className={cn("flex items-center gap-2", state === "problem" ? "font-medium" : "text-muted-foreground")}>
                  <span aria-hidden="true" className={cn("size-2 rounded-full", state === "working" ? "bg-success" : state === "problem" ? "bg-destructive" : "bg-muted-foreground/40")} />{t(`activity.state.${state}`)}
                </dd>
              </div>
            ))}</dl>
          </Block>
          <Block title={t("activity.history")}>
            {workspace.history.length ? <ul className="max-h-96 divide-y overflow-y-auto">{workspace.history.map((event) => <li className="flex items-center justify-between gap-4 px-5 py-3 text-sm" key={event.id}><span>{action(event.action)}</span><LocalTime className="shrink-0 text-muted-foreground" value={event.createdAt} /></li>)}</ul> : <Empty>{t("activity.noHistory")}</Empty>}
          </Block>
        </div>
      </div>
    </div>
  );
}

function Block({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return <section className="flex flex-col gap-3"><div><h2 className="type-section-title">{title}</h2>{description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}</div><Surface>{children}</Surface></section>;
}
function Empty({ children }: { children: React.ReactNode }) { return <p className="px-5 py-6 text-sm text-muted-foreground">{children}</p>; }
