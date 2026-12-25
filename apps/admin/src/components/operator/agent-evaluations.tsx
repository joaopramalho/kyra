"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { AgentEvaluationCallDetail, AgentEvaluationRunSummary } from "@lobbystack/domain";
import { EVALUATION_CALL_MAX_SECONDS, EVALUATION_SCENARIOS } from "@lobbystack/shared";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { LocalTime } from "@/components/operator/local-time";
import { StatusPill, type StatusTone } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { requestJson, saveErrorMessage } from "@/lib/request-json";
import { cn } from "@/lib/utils";

const ENDPOINT = "/api/internal/superadmin/evaluations";
const POLL_MS = 5_000;

type Client = { id: string; name: string; phone: string | null; callable: boolean };
type Run = Omit<AgentEvaluationRunSummary, "createdAt" | "finishedAt"> & { createdAt: string; finishedAt: string | null };
type Call = Omit<AgentEvaluationCallDetail, "startedAt"> & { startedAt: string | null };
type Results = { runs: Run[]; calls: Call[]; selectedRunId: string | null };

const tones: Record<string, StatusTone> = { passed: "success", failed: "danger", unclear: "attention", calling: "open", error: "danger" };
const core = EVALUATION_SCENARIOS.filter((scenario) => scenario.core).map(({ id }) => id);
// A call that can ring a real person has to be ticked on purpose.
const safe = EVALUATION_SCENARIOS.filter((scenario) => !scenario.ringsPerson).map(({ id }) => id);

export function AgentEvaluations({ clients }: { clients: Client[] }) {
  const { t, i18n } = useTranslation("internal");
  const callable = clients.filter((client) => client.callable);
  const [clientId, setClientId] = useState(callable[0]?.id ?? "");
  const [selected, setSelected] = useState<string[]>(core);
  const [runId, setRunId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);

  const results = useQuery({
    queryKey: ["operator", "evaluations", runId],
    queryFn: ({ signal }) => requestJson<Results>(runId ? `${ENDPOINT}?run=${runId}` : ENDPOINT, { signal }),
    refetchInterval: (query) => query.state.data?.runs.some((run) => run.status === "running") ? POLL_MS : false,
    placeholderData: (previous) => previous,
  });
  const runs = results.data?.runs ?? [];
  const run = runs.find((item) => item.id === results.data?.selectedRunId);
  const calls = run ? results.data!.calls : [];
  const name = (id: string) => clients.find((client) => client.id === id)?.name ?? t("common.unknown");
  const busy = runs.some((item) => item.status === "running" && item.businessId === clientId);

  async function send(method: "POST" | "DELETE", body: unknown, done: string) {
    setPending(true);
    try {
      await requestJson(ENDPOINT, { method, body: JSON.stringify(body) });
      toast.success(done);
      if (method === "POST") setRunId(null);
      await results.refetch();
    } catch (error) {
      toast.error(saveErrorMessage(error, t("common.failed"), i18n.language));
      throw error;
    } finally { setPending(false); }
  }

  return (
    <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <Surface className="flex flex-col gap-5 p-5">
        {callable.length ? <>
          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium" htmlFor="evaluation-client">{t("evaluation.client")}</label>
            <NativeSelect className="w-full" id="evaluation-client" onChange={(event) => setClientId(event.target.value)} value={clientId}>
              {callable.map((client) => <NativeSelectOption key={client.id} value={client.id}>{client.name} · {formatPhoneNumberDisplay(client.phone!, i18n.language)}</NativeSelectOption>)}
            </NativeSelect>
          </div>
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-3 text-sm font-medium">{t("evaluation.scenarios")}</legend>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setSelected(core)} size="sm" type="button" variant="outline">{t("evaluation.selectCore")}</Button>
              <Button onClick={() => setSelected(safe)} size="sm" type="button" variant="outline">{t("evaluation.selectAll")}</Button>
            </div>
            {EVALUATION_SCENARIOS.map(({ id }) => (
              <label className="flex items-start gap-3 text-sm" htmlFor={`evaluation-${id}`} key={id}>
                <Checkbox checked={selected.includes(id)} className="mt-0.5" id={`evaluation-${id}`} onCheckedChange={(checked) => setSelected((current) => checked ? [...current, id] : current.filter((item) => item !== id))} />
                <span><span className="block font-medium">{t(`evaluation.scenario.${id}.title`)}</span><span className="block text-muted-foreground">{t(`evaluation.scenario.${id}.expects`)}</span></span>
              </label>
            ))}
          </fieldset>
          <Button disabled={pending || busy || !selected.length} onClick={() => setConfirming(true)} type="button">{t("evaluation.start", { count: selected.length })}</Button>
        </> : <p className="text-sm text-muted-foreground">{t("evaluation.noClients")}</p>}
      </Surface>

      <div className="flex min-w-0 flex-col gap-6">
        {results.isError ? <Surface className="flex flex-wrap items-center justify-between gap-3 p-5 text-sm"><p role="alert">{t("evaluation.loadFailed")}</p><Button onClick={() => void results.refetch()} size="sm" type="button" variant="outline">{t("evaluation.retry")}</Button></Surface> : null}
        {results.isSuccess && !runs.length ? <Surface><p className="px-5 py-6 text-sm text-muted-foreground">{t("evaluation.empty")}</p></Surface> : null}
        {run ? (
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="type-section-title">{name(run.businessId)}</h2>
                <p aria-live="polite" className="mt-1 text-sm text-muted-foreground"><LocalTime value={run.createdAt} /> · {t("evaluation.progress", { finished: run.finished, total: run.total })} · {t("evaluation.summary", { passed: run.passed, failed: run.failed })}</p>
              </div>
              {run.status === "running" && calls.some((call) => call.status === "queued")
                ? <Button disabled={pending} onClick={() => void send("DELETE", { runId: run.id }, t("evaluation.stopped")).catch(() => undefined)} size="sm" type="button" variant="outline">{t("evaluation.stop")}</Button>
                : null}
            </div>
            {run.errorCode ? <p className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm" role="alert">{t([`evaluation.error.${run.errorCode}`, "evaluation.error.other"])}</p> : null}
            <Surface className="divide-y">{calls.map((call) => <CallResult call={call} key={call.id} />)}</Surface>
          </section>
        ) : null}
        {runs.length > 1 ? (
          <section className="flex flex-col gap-3">
            <h2 className="type-section-title">{t("evaluation.history")}</h2>
            <Surface className="divide-y">
              {runs.map((item) => (
                <button aria-current={item.id === run?.id ? "true" : undefined} className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-muted/50" key={item.id} onClick={() => setRunId(item.id)} type="button">
                  <span className="min-w-0"><span className="block truncate font-medium">{name(item.businessId)}</span><span className="block text-muted-foreground"><LocalTime value={item.createdAt} /> · {t("evaluation.summary", { passed: item.passed, failed: item.failed })}</span></span>
                  <StatusPill tone={item.status === "running" ? "open" : item.status === "failed" ? "danger" : "quiet"}>{t(`evaluation.runStatus.${item.status}`)}</StatusPill>
                </button>
              ))}
            </Surface>
          </section>
        ) : null}
      </div>

      <ConfirmActionDialog
        cancelLabel={t("common.cancel")}
        confirmLabel={t("evaluation.confirm")}
        description={t("evaluation.confirmBody", { minutes: Math.ceil(selected.length * EVALUATION_CALL_MAX_SECONDS / 60) })}
        onConfirm={() => send("POST", { tenantId: clientId, scenarioIds: EVALUATION_SCENARIOS.map(({ id }) => id).filter((id) => selected.includes(id)) }, t("evaluation.started"))}
        onOpenChange={setConfirming}
        open={confirming}
        pending={pending}
        title={t("evaluation.confirmTitle", { client: name(clientId) })}
      />
    </div>
  );
}

function CallResult({ call }: { call: Call }) {
  const { t } = useTranslation("internal");
  const state = call.status === "completed" ? call.verdict ?? "unclear" : call.status;
  const title = t([`evaluation.scenario.${call.scenarioId}.title`, "common.unknown"]);
  const heading = (
    <span className="min-w-0">
      <span className="block font-medium">{title}</span>
      {call.reason ? <span className="block text-muted-foreground">{call.reason}</span>
        : call.errorCode ? <span className="block text-muted-foreground">{t([`evaluation.error.${call.errorCode}`, "evaluation.error.other"])}</span>
          : call.status === "completed" ? <span className="block text-muted-foreground">{t("evaluation.noGrade")}</span> : null}
    </span>
  );
  const pill = <StatusPill tone={tones[state] ?? "quiet"}>{t(`evaluation.result.${state}`)}</StatusPill>;
  if (call.status !== "completed" && !call.transcript.length) return <div className="flex items-start justify-between gap-4 px-5 py-4 text-sm">{heading}{pill}</div>;
  return (
    <details className="group text-sm">
      <summary className="flex cursor-pointer list-none items-start justify-between gap-4 px-5 py-4 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        {heading}
        <span className="flex shrink-0 items-center gap-2">{pill}<ChevronDown aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-open:rotate-180" /></span>
      </summary>
      <div className="flex flex-col gap-4 px-5 pb-5">
        <p className="text-muted-foreground">{t("evaluation.expects", { text: t([`evaluation.scenario.${call.scenarioId}.expects`, "common.unknown"]) })}</p>
        {call.checks.length ? (
          <ul className="flex flex-col gap-1.5">
            {call.checks.map((check) => (
              <li className="flex items-center gap-2" key={check.id}>
                {check.passed ? <Check aria-label={t("evaluation.checkPassed")} className="size-4 text-success" /> : <X aria-label={t("evaluation.checkFailed")} className="size-4 text-destructive" />}
                {t(`evaluation.check.${check.id}`)}
              </li>
            ))}
          </ul>
        ) : null}
        {call.durationSeconds !== null ? <p className="text-muted-foreground">{t("evaluation.duration", { minutes: Math.floor(call.durationSeconds / 60), seconds: call.durationSeconds % 60 })}{call.providerCredits !== null ? ` · ${t("evaluation.credits", { count: call.providerCredits })}` : ""}</p> : null}
        <div className="flex flex-col gap-2">
          <h3 className="font-medium">{t("evaluation.transcript")}</h3>
          {call.transcript.length ? (
            <ol className="flex flex-col gap-2">
              {call.transcript.map((turn, index) => (
                <li className={cn("max-w-[85%] rounded-xl px-3 py-2", turn.speaker === "caller" ? "self-end bg-muted" : "self-start border")} key={index}>
                  <span className="block text-xs text-muted-foreground">{t(`evaluation.${turn.speaker}`)}{turn.at !== null ? ` · ${Math.floor(turn.at / 60)}:${String(Math.floor(turn.at % 60)).padStart(2, "0")}` : ""}</span>
                  <span>{turn.text}</span>
                </li>
              ))}
            </ol>
          ) : <p className="text-muted-foreground">{t("evaluation.noTranscript")}</p>}
        </div>
      </div>
    </details>
  );
}
