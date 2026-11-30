import type { CallControl } from "@lobbystack/agent-core";
import { prepareLiveCallTransfer, recordLiveCallTransferResult, type DomainContext, type LiveTransferResult } from "@lobbystack/domain";
import { transferPolicyRejection, type BusinessContextSnapshot } from "@lobbystack/shared";
import { APIConnectionTimeoutError } from "openai";
import type OpenAI from "openai";

const REFER_TIMEOUT_MS = 8_000;

export function createLiveTransfer(input: {
  domain: DomainContext;
  client: OpenAI;
  snapshot: BusinessContextSnapshot;
  call: { businessId: string; callId: string; sessionId: string };
  signal: AbortSignal;
}) {
  const started = Date.now();
  let pending: ReturnType<NonNullable<CallControl["transfer"]>> | undefined;
  let result: LiveTransferResult | undefined;
  let dispatching = false;
  let preparationDenied = false;

  function log(event: string, details: Record<string, string | number | boolean | undefined> = {}) {
    console.info(JSON.stringify({ event, ...input.call, elapsedMs: Date.now() - started, ...details }));
  }

  async function record(state: LiveTransferResult) {
    result = state;
    try {
      await recordLiveCallTransferResult(input.domain, { ...input.call, result: state });
    } catch {
      log("live.transfer.persistence_failed", { state });
    }
  }

  async function perform(destination: string): ReturnType<NonNullable<CallControl["transfer"]>> {
    const { domain, call, signal } = input;
    try {
      const preparation = await prepareLiveCallTransfer(domain, call);
      log("live.transfer.preparation", { state: preparation });
      if (preparation === "already_requested") return "already_requested";
      if (preparation !== "preparing") {
        preparationDenied = true;
        return "unavailable";
      }
    } catch {
      log("live.transfer.preparation_failed", { reason: "reservation_error" });
      return "unavailable";
    }
    if (signal.aborted) {
      await record("caller_disconnected");
      return "unavailable";
    }

    dispatching = true;
    log("live.transfer.refer_submitted");
    // The SDK timeout bounds how long we wait. An ambiguous response cannot
    // safely be retried because the provider may already have received REFER.
    try {
      await input.client.live.sessions.refer(call.sessionId, { target_uri: `tel:${destination}` }, { timeout: REFER_TIMEOUT_MS, maxRetries: 0 });
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : undefined;
      const timedOut = error instanceof APIConnectionTimeoutError;
      const rejected = status !== undefined && status >= 400 && status < 500 && status !== 408;
      const state = rejected ? "failed" : timedOut || status === 408 ? "timed_out" : "outcome_unknown";
      log("live.transfer.provider_response", { state, httpStatus: status });
      await record(state);
      if (!rejected) log("live.transfer.outcome_unknown", { reason: state });
      return rejected ? "unavailable" : "outcome_unknown";
    }
    log("live.transfer.provider_response", { state: "submitted", httpStatus: 200 });
    await record("submitted");
    return "submitted";
  }

  return {
    async request(evidence: Parameters<NonNullable<CallControl["transfer"]>>[0]): ReturnType<NonNullable<CallControl["transfer"]>> {
      const { snapshot, signal } = input;
      const destination = snapshot.transferPolicy.transferNumber;
      const reason = destination && !/^\+[1-9]\d{7,14}$/.test(destination)
        ? "invalid_destination" : transferPolicyRejection(snapshot, evidence);
      log("live.transfer.policy_evaluated", { mode: snapshot.transferPolicy.mode, allowed: !reason, callerRequested: evidence.callerRequested === true, reason });
      if (reason || !destination || signal.aborted || preparationDenied) return "unavailable";
      if (pending) return pending;
      if (dispatching) return result === "failed" ? "unavailable" : "already_requested";
      pending = perform(destination).finally(() => { pending = undefined; });
      return pending;
    },
    providerMayHaveTransfer() {
      return dispatching && result !== "failed";
    },
    async finalize() {
      if (dispatching) await pending;
      if (result === "submitted") {
        log("live.transfer.outcome_unknown", { reason: "no_correlated_destination_event" });
        await record("outcome_unknown");
      }
      return result;
    },
  };
}
