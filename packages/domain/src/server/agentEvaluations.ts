import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";

import { agentEvaluationCalls, agentEvaluationRuns, appointments, businesses, calls, enqueueOutbox, transcripts, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { EVALUATION_CALL_MAX_SECONDS, evaluationScenario, type EvaluationCheckId, type EvaluationScenario } from "@lobbystack/shared";

import { requirePlatformAdmin } from "../authz";
import { cancelAppointmentInTransaction } from "./booking";
import type { DomainContext } from "./context";

type Context = { db: Database };
type Turn = { speaker: "caller" | "receptionist"; text: string; at: number | null };
type CallRow = typeof agentEvaluationCalls.$inferSelect;

export type AgentEvaluationVerdict = "passed" | "failed" | "unclear";
export type AgentEvaluationCaller = {
  /** Resolves once the receptionist is on the line. The call then runs by itself. */
  placeCall(input: { businessId: string; scenario: EvaluationScenario; maxSeconds: number }): Promise<{ callId: string }>;
  /** "lost" when this worker isn't the one holding the call, as after a restart. */
  readCall(callId: string): { state: "pending" | "lost" } | { state: "done"; durationSeconds: number; endedBecause: string; transcript: Turn[] };
};
export type AgentEvaluationJudge = (input: { expectation: string; heard: Turn[]; recorded: Turn[]; facts: Record<string, unknown> }) => Promise<{ verdict: AgentEvaluationVerdict; reason: string }>;

const POLL_MS = 5_000;
/** After this a call is given up on. */
const GIVE_UP_MS = (EVALUATION_CALL_MAX_SECONDS + 120) * 1000;
/** The receptionist's side saves its transcript a little after the caller's side ends. */
const SETTLE_MS = 60_000;
/** Runs once kept the number they phoned. Recorded callers connect directly. */
const NO_NUMBER = "";
/** A run that hasn't moved for this long lost its worker, and may be replaced. */
const STALE_MS = 20 * 60_000;

const badRequest = (message: string, code: string, status = 400) => Object.assign(new Error(message), { status, code });

async function withAdmin<T>(context: Context, actorUserId: string, businessId: string | undefined, run: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: actorUserId, ...(businessId ? { businessId } : {}) }, async (tx) => {
    await requirePlatformAdmin(tx, actorUserId);
    return await run(tx);
  });
}

async function scheduleAdvance(tx: DatabaseTransaction, input: { businessId: string; runId: string; tick: number; delayMs: number }): Promise<void> {
  await enqueueOutbox(tx, {
    topic: "agentEvaluation.advance",
    businessId: input.businessId,
    aggregateType: "agent_evaluation",
    aggregateId: input.runId,
    dedupeKey: `agent-evaluation:${input.runId}:${input.tick}`,
    availableAt: new Date(Date.now() + input.delayMs),
    payload: { runId: input.runId, tick: input.tick },
  });
}

/** Queues test calls to a client's receptionist. The worker places them one at a time. */
export async function startAgentEvaluation(context: Context, input: { actorUserId: string; tenantId: string; scenarioIds: string[] }): Promise<{ runId: string }> {
  const scenarioIds = [...new Set(input.scenarioIds)];
  if (!scenarioIds.length || scenarioIds.some((id) => !evaluationScenario(id))) throw badRequest("Choose at least one test call.", "invalid_request");
  return await withAdmin(context, input.actorUserId, input.tenantId, async (tx) => {
    const [client] = await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, input.tenantId));
    if (!client) throw badRequest("Client not found.", "not_found", 404);
    await tx.update(agentEvaluationRuns).set({ status: "failed", errorCode: "stalled", finishedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(agentEvaluationRuns.businessId, input.tenantId), eq(agentEvaluationRuns.status, "running"), lt(agentEvaluationRuns.updatedAt, new Date(Date.now() - STALE_MS))));
    const [run] = await tx.insert(agentEvaluationRuns).values({ businessId: input.tenantId, toNumber: NO_NUMBER, createdByUserId: input.actorUserId })
      .onConflictDoNothing().returning({ id: agentEvaluationRuns.id });
    if (!run) throw badRequest("Test calls to this client are already running.", "already_running", 409);
    await tx.insert(agentEvaluationCalls).values(scenarioIds.map((scenarioId, position) => ({ runId: run.id, businessId: input.tenantId, position, scenarioId })));
    await scheduleAdvance(tx, { businessId: input.tenantId, runId: run.id, tick: 0, delayMs: 0 });
    return { runId: run.id };
  });
}

/** Skips the calls that haven't started. One already on the line finishes and is still graded. */
export async function stopAgentEvaluation(context: Context, input: { actorUserId: string; runId: string }): Promise<{ skipped: number }> {
  return await withAdmin(context, input.actorUserId, undefined, async (tx) => {
    const rows = await tx.update(agentEvaluationCalls).set({ status: "skipped", finishedAt: new Date() })
      .where(and(eq(agentEvaluationCalls.runId, input.runId), eq(agentEvaluationCalls.status, "queued"))).returning({ id: agentEvaluationCalls.id });
    return { skipped: rows.length };
  });
}

export type AgentEvaluationRunSummary = {
  id: string; businessId: string; status: string; errorCode: string | null; createdAt: Date; finishedAt: Date | null;
  total: number; finished: number; passed: number; failed: number;
};
export type AgentEvaluationCallDetail = Pick<CallRow, "id" | "scenarioId" | "status" | "errorCode" | "callId" | "startedAt" | "durationSeconds" | "verdict" | "reason" | "checks" | "transcript">;

export async function listAgentEvaluations(context: Context, input: { actorUserId: string; runId?: string }): Promise<{ runs: AgentEvaluationRunSummary[]; calls: AgentEvaluationCallDetail[]; selectedRunId: string | null }> {
  return await withAdmin(context, input.actorUserId, undefined, async (tx) => {
    const count = (condition: ReturnType<typeof sql>) => sql<number>`(count(*) filter (where ${condition}))::int`;
    const runs = await tx.select({
      id: agentEvaluationRuns.id, businessId: agentEvaluationRuns.businessId, status: agentEvaluationRuns.status, errorCode: agentEvaluationRuns.errorCode,
      createdAt: agentEvaluationRuns.createdAt, finishedAt: agentEvaluationRuns.finishedAt,
      total: sql<number>`count(*)::int`,
      finished: count(sql`${agentEvaluationCalls.status} not in ('queued', 'calling')`),
      passed: count(sql`${agentEvaluationCalls.verdict} = 'passed'`),
      failed: count(sql`${agentEvaluationCalls.verdict} = 'failed'`),
    }).from(agentEvaluationRuns).innerJoin(agentEvaluationCalls, eq(agentEvaluationCalls.runId, agentEvaluationRuns.id))
      .groupBy(agentEvaluationRuns.id).orderBy(desc(agentEvaluationRuns.createdAt)).limit(30);
    const selectedRunId = input.runId ?? runs[0]?.id ?? null;
    const details = selectedRunId ? await tx.select({
      id: agentEvaluationCalls.id, scenarioId: agentEvaluationCalls.scenarioId, status: agentEvaluationCalls.status, errorCode: agentEvaluationCalls.errorCode,
      callId: agentEvaluationCalls.callId, startedAt: agentEvaluationCalls.startedAt, durationSeconds: agentEvaluationCalls.durationSeconds,
      verdict: agentEvaluationCalls.verdict, reason: agentEvaluationCalls.reason,
      checks: agentEvaluationCalls.checks, transcript: agentEvaluationCalls.transcript,
    }).from(agentEvaluationCalls).where(eq(agentEvaluationCalls.runId, selectedRunId)).orderBy(asc(agentEvaluationCalls.position)) : [];
    return { runs, calls: details, selectedRunId };
  });
}

type CallFacts = { callId: string; ended: boolean; disposition: string | null; recorded: Turn[]; bookings: Array<{ id: string; startsAt: string; timezone: string; status: string; hasAddress: boolean }> };

async function loadFacts(tx: DatabaseTransaction, businessId: string, item: CallRow): Promise<CallFacts | null> {
  if (!item.callId) return null;
  const [call] = await tx.select({ id: calls.id, endedAt: calls.endedAt, disposition: calls.disposition }).from(calls)
    .where(and(eq(calls.businessId, businessId), eq(calls.id, item.callId)));
  if (!call) return null;
  const turns = await tx.select({ speaker: transcripts.speaker, text: transcripts.text }).from(transcripts)
    .where(and(eq(transcripts.callId, call.id), eq(transcripts.businessId, businessId))).orderBy(asc(transcripts.sequence));
  const bookings = await tx.select({ id: appointments.id, startsAt: appointments.startsAt, timezone: appointments.timezone, status: appointments.status, location: appointments.serviceLocation }).from(appointments)
    .where(and(eq(appointments.businessId, businessId), eq(appointments.originCallId, call.id)));
  return {
    callId: call.id, ended: call.endedAt !== null, disposition: call.disposition,
    recorded: turns.map((turn) => ({ speaker: turn.speaker === "caller" ? "caller" : "receptionist", text: turn.text, at: null })),
    bookings: bookings.map((row) => ({ id: row.id, startsAt: row.startsAt.toISOString(), timezone: row.timezone, status: row.status, hasAddress: row.location !== null })),
  };
}

const RECEPTIONIST_ENDINGS = new Set(["caller_finished", "silence_timeout"]);

export function runEvaluationChecks(checks: EvaluationCheckId[], facts: Pick<CallFacts, "disposition" | "bookings"> | null): Array<{ id: EvaluationCheckId; passed: boolean }> {
  if (!facts) return [{ id: "answered", passed: false }];
  const active = facts.bookings.filter((booking) => booking.status !== "canceled");
  const results: Record<EvaluationCheckId, () => boolean> = {
    answered: () => true,
    booked: () => active.length === 1,
    not_booked: () => facts.bookings.length === 0,
    address_saved: () => active.length > 0 && active.every((booking) => booking.hasAddress),
    receptionist_hung_up: () => RECEPTIONIST_ENDINGS.has(facts.disposition ?? ""),
  };
  return (["answered", ...checks] as EvaluationCheckId[]).map((id) => ({ id, passed: results[id]() }));
}

/** Frees the times that test bookings took, in the client's calendar too. */
async function removeTestBookings(tx: DatabaseTransaction, businessId: string, userId: string | null, facts: CallFacts | null): Promise<void> {
  for (const booking of facts?.bookings ?? []) {
    if (booking.status !== "canceled") await cancelAppointmentInTransaction(tx, { businessId, appointmentId: booking.id, change: { source: "operator", userId: userId! } });
  }
}

/**
 * Moves a run one step: places the next call, or checks on the one in progress
 * and grades it once it is over. Then queues its own next step. A call is
 * claimed before it is placed and never placed twice, because each costs money.
 */
export async function advanceAgentEvaluation(
  context: DomainContext,
  dependencies: { caller?: AgentEvaluationCaller | undefined; judge?: AgentEvaluationJudge | undefined; now?: () => Date },
  input: { businessId: string; runId: string; tick: number },
): Promise<"waiting" | "finished" | "skipped"> {
  const now = dependencies.now ?? (() => new Date());
  const { businessId, runId } = input;
  const inBusiness = async <T>(run: (tx: DatabaseTransaction) => Promise<T>) => await withBusinessTransaction(context.db, { businessId, actorType: "worker" }, run);

  const next = async (delayMs: number) => {
    await inBusiness(async (tx) => {
      await tx.update(agentEvaluationRuns).set({ updatedAt: now() }).where(and(eq(agentEvaluationRuns.id, runId), eq(agentEvaluationRuns.status, "running")));
      await scheduleAdvance(tx, { businessId, runId, tick: input.tick + 1, delayMs });
    });
    return "waiting" as const;
  };
  const finishRun = async (errorCode: string | null) => {
    await inBusiness(async (tx) => {
      if (errorCode) await tx.update(agentEvaluationCalls).set({ status: "skipped", finishedAt: now() }).where(and(eq(agentEvaluationCalls.runId, runId), eq(agentEvaluationCalls.status, "queued")));
      await tx.update(agentEvaluationRuns).set({ status: errorCode ? "failed" : "completed", errorCode, finishedAt: now(), updatedAt: now() })
        .where(and(eq(agentEvaluationRuns.id, runId), eq(agentEvaluationRuns.status, "running")));
    });
    return "finished" as const;
  };

  const step = await inBusiness(async (tx) => {
    const [run] = await tx.select().from(agentEvaluationRuns).where(and(eq(agentEvaluationRuns.id, runId), eq(agentEvaluationRuns.businessId, businessId), eq(agentEvaluationRuns.status, "running"))).for("update");
    if (!run) return null;
    const [item] = await tx.select().from(agentEvaluationCalls)
      .where(and(eq(agentEvaluationCalls.runId, runId), inArray(agentEvaluationCalls.status, ["calling", "queued"])))
      // "calling" sorts before "queued": what is on the line comes first.
      .orderBy(asc(agentEvaluationCalls.status), asc(agentEvaluationCalls.position)).limit(1);
    if (!item) return { run, item: null, claimed: false };
    if (item.status === "calling" || !dependencies.caller) return { run, item, claimed: false };
    const startedAt = now();
    await tx.update(agentEvaluationCalls).set({ status: "calling", startedAt }).where(eq(agentEvaluationCalls.id, item.id));
    return { run, item: { ...item, status: "calling", startedAt }, claimed: true };
  });
  if (!step) return "skipped";
  const { run, item } = step;
  if (!item) return await finishRun(null);
  if (!dependencies.caller) return await finishRun("not_configured");
  const scenario = evaluationScenario(item.scenarioId);

  if (step.claimed) {
    try {
      if (!scenario) throw Object.assign(new Error("Unknown scenario."), { code: "unknown_scenario" });
      const placed = await dependencies.caller.placeCall({ businessId, scenario, maxSeconds: EVALUATION_CALL_MAX_SECONDS });
      await inBusiness(async (tx) => {
        await tx.update(agentEvaluationCalls).set({ callId: placed.callId }).where(eq(agentEvaluationCalls.id, item.id));
      });
      return await next(POLL_MS);
    } catch (error) {
      const failure = error as { code?: unknown; stopsRun?: unknown };
      const errorCode = typeof failure.code === "string" ? failure.code.slice(0, 64) : "unavailable";
      await inBusiness(async (tx) => {
        await tx.update(agentEvaluationCalls).set({ status: "error", errorCode, finishedAt: now() }).where(eq(agentEvaluationCalls.id, item.id));
      });
      return failure.stopsRun === true ? await finishRun(errorCode) : await next(POLL_MS);
    }
  }

  const elapsedMs = now().getTime() - item.startedAt!.getTime();
  const result = item.callId ? dependencies.caller.readCall(item.callId) : { state: "lost" as const };
  if (result.state === "pending" && elapsedMs < GIVE_UP_MS) return await next(POLL_MS);

  const facts = await inBusiness(async (tx) => await loadFacts(tx, businessId, item));
  if (facts && !facts.ended && result.state === "done" && elapsedMs < Math.min(result.durationSeconds * 1000 + SETTLE_MS, GIVE_UP_MS)) return await next(POLL_MS);

  let outcome: Partial<CallRow>;
  if (result.state !== "done") {
    outcome = { status: "error", errorCode: result.state === "lost" ? "interrupted" : "timed_out", transcript: facts?.recorded ?? [] };
  } else {
    const checks = runEvaluationChecks(scenario?.checks ?? [], facts);
    const heard = result.transcript;
    const judged = facts && scenario && dependencies.judge ? await dependencies.judge({
      expectation: scenario.expectation, heard, recorded: facts.recorded,
      facts: { bookings: facts.bookings.map(({ id: _id, ...booking }) => booking), receptionistRecordedEnding: facts.disposition, callEndedBecause: result.endedBecause, durationSeconds: result.durationSeconds },
    }).catch(() => null) : null;
    outcome = {
      status: "completed", durationSeconds: result.durationSeconds,
      transcript: heard.length ? heard : facts?.recorded ?? [], checks, reason: judged?.reason.slice(0, 2_000) ?? null,
      // What our records prove outranks the model's opinion.
      verdict: checks.some((check) => !check.passed) ? "failed" : judged?.verdict ?? "unclear",
    };
  }
  await inBusiness(async (tx) => {
    const [saved] = await tx.update(agentEvaluationCalls).set({ ...outcome, finishedAt: now() })
      .where(and(eq(agentEvaluationCalls.id, item.id), eq(agentEvaluationCalls.status, "calling"))).returning({ id: agentEvaluationCalls.id });
    if (saved) await removeTestBookings(tx, businessId, run.createdByUserId, facts);
  });
  console.info(JSON.stringify({
    event: "evaluation.call_graded", businessId, callId: item.callId, scenario: item.scenarioId, status: outcome.status, verdict: outcome.verdict ?? null,
    failedChecks: (outcome.checks ?? []).filter((check) => !check.passed).map((check) => check.id),
  }));
  return await next(1_000);
}
