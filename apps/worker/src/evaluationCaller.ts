import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { buildTestCallSessionConfig, openPrimarySocket, RecordedCaller, type NextLinePicker, type PrimarySocket, type RecordedCallResult } from "@lobbystack/agent-core";
import { finishLiveCall, getCachedBusinessSnapshot, startLiveWebCall, type AgentEvaluationCaller, type DomainContext } from "@lobbystack/domain";
import { EVALUATION_CLIPS, type EvaluationClipId } from "@lobbystack/shared";
import { redactOtelExceptionText } from "@lobbystack/telemetry/node";
import OpenAI from "openai";

import type { AttachRequest } from "./liveCalls";

/** Finished calls are read within seconds; keep them a little longer than a run can wait. */
const KEEP_RESULT_MS = 15 * 60_000;

const stopsRun = (code: string) => Object.assign(new Error(`Test calls can't run: ${code}.`), { code, stopsRun: true });

function logFailure(businessId: string, scenario: string, error: unknown): void {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  console.error(JSON.stringify({ event: "evaluation.call_failed", businessId, scenario, message: redactOtelExceptionText(cause instanceof Error ? cause.message : String(cause)) }));
}

/** The number the recorded caller also says out loud. Reserved for fiction, so nobody has it. */
const CALLER_PHONE = "+13055550188";

/** The recordings sit next to `src`, and next to `dist` in the built image. */
export function loadEvaluationClips(): Map<EvaluationClipId, Buffer> {
  const folder = ["../evaluation-audio/", "../../evaluation-audio/"].map((path) => fileURLToPath(new URL(path, import.meta.url))).find(existsSync);
  if (!folder) throw stopsRun("recordings_missing");
  try {
    return new Map((Object.keys(EVALUATION_CLIPS) as EvaluationClipId[]).map((id) => [id, readFileSync(`${folder}${id}.ulaw`)]));
  } catch {
    throw stopsRun("recordings_missing");
  }
}

/**
 * Puts a recorded customer through to a client's receptionist. It takes the
 * browser-call path without a browser: same instructions, tools and hangup,
 * and a caller ID as on a real call, but no phone line, so the only cost is OpenAI's.
 */
export function createEvaluationCaller(input: {
  domain: DomainContext;
  attach: (request: AttachRequest) => Promise<void>;
  pick: NextLinePicker;
  openSocket: () => PrimarySocket;
}): AgentEvaluationCaller {
  const calls = new Map<string, RecordedCallResult | null>();
  let clips: Map<EvaluationClipId, Buffer> | undefined;
  return {
    placeCall: async ({ businessId, scenario, maxSeconds }) => {
      clips ??= loadEvaluationClips();
      const snapshot = await getCachedBusinessSnapshot(input.domain, { businessId });
      if (!snapshot) throw stopsRun("client_not_ready");
      const caller = new RecordedCaller({ socket: input.openSocket(), session: buildTestCallSessionConfig(snapshot), scenario, clips, pick: input.pick, maxSeconds });
      const sessionId = await caller.start().catch((error: { code?: string }) => {
        logFailure(businessId, scenario.id, error);
        throw error.code === "provider_refused" ? stopsRun("provider_refused") : error;
      });
      let callId: string | undefined;
      try {
        const call = await startLiveWebCall(input.domain, { businessId, sessionId, widgetId: "agent-evaluation", billable: false, maxDurationMs: maxSeconds * 1000, sessionPurpose: "evaluation" });
        callId = call.callId;
        await input.attach({ sessionId, businessId, callId, conversationId: call.conversationId, channel: "web_voice", callerPhone: CALLER_PHONE, maxDurationMs: maxSeconds * 1000 });
      } catch (error) {
        logFailure(businessId, scenario.id, error);
        caller.hangUp("caller_failed");
        if (callId) await finishLiveCall(input.domain, { businessId, callId, seconds: 0, end: "setup_failed" }).catch(() => undefined);
        throw Object.assign(new Error("The receptionist didn't join the test call.", { cause: error }), { code: "receptionist_unavailable" });
      }
      const placed = callId;
      calls.set(placed, null);
      void caller.finished.then((result) => {
        calls.set(placed, result);
        console.info(JSON.stringify({ event: "evaluation.call_ended", businessId, callId: placed, scenario: scenario.id, endedBecause: result.endedBecause, durationSeconds: result.durationSeconds, turns: result.transcript.length }));
        setTimeout(() => calls.delete(placed), KEEP_RESULT_MS).unref();
      });
      return { callId: placed };
    },
    readCall: (callId) => {
      const result = calls.get(callId);
      if (result === undefined) return { state: "lost" };
      return result ? { state: "done", ...result } : { state: "pending" };
    },
  };
}

/** Undefined without an OpenAI key; the console then says test calls aren't set up. */
export function createOpenAiEvaluationCaller(input: Pick<Parameters<typeof createEvaluationCaller>[0], "domain" | "attach"> & { pick: NextLinePicker | undefined }): AgentEvaluationCaller | undefined {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey || !input.pick) return undefined;
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  return createEvaluationCaller({ domain: input.domain, attach: input.attach, pick: input.pick, openSocket: () => openPrimarySocket(client) });
}
