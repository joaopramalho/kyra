import { and, eq, isNull } from "drizzle-orm";

import { calls, contacts, enqueueOutbox, withBusinessTransaction } from "@lobbystack/db";

import { applyNonAiUsageInTransaction, reserveOutboundCallAttempt } from "./billing";
import type { DomainContext } from "./context";
import { recordProspectDemoCallOutcome } from "./demos";
import { recordUnitEconomicsEventInTransaction } from "./unitEconomics";
import { enqueueUsageSyncInTransaction } from "./usage";
import { enqueueLiveRecordingInTransaction } from "./liveRecording";
import { enqueueLiveTransferCheck } from "./liveTransferOutcome";
import { takeMessageForStaff } from "./receptionistActions";
import { completeCall, setTransferState, startCall, upsertTranscript } from "./voice";

// Phone calls answered by GPT-Live over OpenAI SIP. OpenAI hosts the audio; we
// keep the same call records, billing and transcripts as the Twilio media path.

export const LIVE_CALL_PROVIDER = "openai_live";

// gpt-live-1 voice sessions: $0.05 per minute, billed per second.
// https://developers.openai.com/api/docs/models/gpt-live-1
const LIVE_PRICING = { usdPerMinute: 0.05, version: "gpt-live-1-2026-07", source: "https://developers.openai.com/api/docs/models/gpt-live-1", effectiveDate: "2026-07-08" };

/** Why a live call ended, mapped to the dispositions billing already knows. */
export type LiveCallEnd =
  | "caller_finished"
  | "caller_hung_up"
  | "spam"
  | "abuse"
  | "silence_timeout"
  | "duration_limit"
  | "transferred"
  | "transfer_outcome_unknown"
  | "connection_lost"
  | "session_expired"
  | "content_blocked"
  | "blocked_contact"
  | "setup_failed";

const DISPOSITIONS: Record<LiveCallEnd, string> = {
  caller_finished: "caller_finished",
  caller_hung_up: "caller_hung_up",
  spam: "spam_ended",
  abuse: "abuse_ended",
  silence_timeout: "silence_timeout",
  duration_limit: "duration_limit",
  transferred: "transferred",
  transfer_outcome_unknown: "transfer_outcome_unknown",
  connection_lost: "connection_lost",
  session_expired: "session_expired",
  content_blocked: "content_blocked",
  blocked_contact: "blocked_contact",
  setup_failed: "setup_failed",
};

/**
 * Creates the call record and reserves voice minutes before the call is
 * accepted. Throws a 402 `voice_limit_reached` error when the plan is out of
 * minutes. `blocked` means the operator blocked this caller.
 */
export async function startLivePhoneCall(context: DomainContext, input: { businessId: string; sessionId: string; from: string; to: string }) {
  const call = await startCall(context, {
    businessId: input.businessId,
    provider: LIVE_CALL_PROVIDER,
    providerCallId: input.sessionId,
    from: input.from,
    to: input.to,
    transport: "voice",
    gatewaySessionId: input.sessionId,
  });
  return { callId: call.callId, conversationId: call.conversationId, blocked: call.blocked, duplicate: call.duplicate, ended: call.ended ?? false };
}

/**
 * Records a browser call (dashboard test call, website widget, prospect demo)
 * and reserves minutes for it, capped by what the plan has left. Throws a 402
 * `voice_limit_reached` error when nothing is left. `maxDurationMs` in the
 * result is how long the call may run.
 */
export async function startLiveWebCall(
  context: DomainContext,
  input: { businessId: string; sessionId: string; widgetId: string; billable: boolean; maxDurationMs?: number; sessionPurpose?: string; prospectDemoId?: string; originUrl?: string; userAgent?: string },
) {
  const call = await startCall(context, {
    businessId: input.businessId,
    provider: LIVE_CALL_PROVIDER,
    providerCallId: input.sessionId,
    from: "web",
    to: "web",
    transport: "web_voice",
    gatewaySessionId: input.sessionId,
    widgetId: input.widgetId,
    billable: input.billable,
    ...(input.maxDurationMs !== undefined ? { maxDurationMs: input.maxDurationMs } : {}),
    ...(input.sessionPurpose ? { sessionPurpose: input.sessionPurpose } : {}),
    ...(input.prospectDemoId ? { prospectDemoId: input.prospectDemoId } : {}),
    ...(input.originUrl ? { originUrl: input.originUrl } : {}),
    ...(input.userAgent ? { userAgent: input.userAgent } : {}),
  });
  return { callId: call.callId, conversationId: call.conversationId, maxDurationMs: call.webCallMaxDurationMs };
}

/** Marks when audio started flowing; test-call progress counts only calls that connected. */
export async function markLiveCallMediaStarted(context: DomainContext, input: { businessId: string; callId: string; at?: Date }) {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    await tx.update(calls).set({ mediaStartedAt: input.at ?? new Date(), updatedAt: new Date() }).where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId), isNull(calls.mediaStartedAt)));
  });
}

/** Saves one finished turn of the conversation. */
export async function saveLiveCallTurn(context: DomainContext, input: { businessId: string; callId: string; sequence: number; speaker: "caller" | "assistant"; text: string }) {
  const text = input.text.trim();
  if (!text) return;
  await upsertTranscript(context, { businessId: input.businessId, callId: input.callId, sequence: input.sequence, speaker: input.speaker, text, final: true });
}

export type LiveTransferPreparation = "preparing" | "already_requested" | "capability_unavailable" | "usage_limit_reached";

/** Claim the tenant-owned, open SIP session before reserving a provider attempt. */
export async function prepareLiveCallTransfer(context: DomainContext, input: { businessId: string; callId: string; sessionId: string }): Promise<LiveTransferPreparation> {
  const claimed = await setTransferState(context, {
    ...input, transferState: "requested", expectedStates: [null, "none", "idle"],
    activeSession: { id: input.sessionId, provider: LIVE_CALL_PROVIDER },
  });
  if (!claimed) return "already_requested";

  let transferState: Exclude<LiveTransferPreparation, "already_requested">;
  try {
    // Reservation enforces outbound_voice and the plan limit in its transaction.
    const reservation = await reserveOutboundCallAttempt(context, { businessId: input.businessId, sourceKey: `outbound_call:${input.callId}` });
    transferState = reservation.allowed ? "preparing" : "usage_limit_reached";
  } catch (error) {
    if (typeof error !== "object" || !error || !("code" in error) || error.code !== "tenant_capability_disabled") {
      await setTransferState(context, { ...input, transferState: "failed", expectedStates: ["requested"] });
      throw error;
    }
    transferState = "capability_unavailable";
  }
  // Queued before the provider is asked, so no crash can leave the outcome unchecked.
  if (transferState === "preparing") await enqueueLiveTransferCheck(context, { businessId: input.businessId, callId: input.callId, requestedAt: new Date(), attempt: 0 });
  const prepared = await setTransferState(context, { ...input, transferState, expectedStates: ["requested"] });
  return prepared ? transferState : "already_requested";
}

export type LiveTransferResult = "submitted" | "failed" | "timed_out" | "outcome_unknown" | "caller_disconnected";

export async function recordLiveCallTransferResult(context: DomainContext, input: { businessId: string; callId: string; result: LiveTransferResult }) {
  const recorded = await setTransferState(context, {
    ...input, transferState: input.result,
    expectedStates: input.result === "outcome_unknown" ? ["preparing", "submitted"] : ["preparing"],
  });
  if (recorded && input.result === "caller_disconnected") {
    // The worker can establish that it never dispatched a REFER in this case.
    await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
      const usageEventId = await applyNonAiUsageInTransaction(tx, { operation: "correct", businessId: input.businessId, sourceKey: `outbound_call:${input.callId}`, usageKind: "outbound_call_attempts", quantity: 0 });
      await enqueueUsageSyncInTransaction(tx, { businessId: input.businessId, usageEventId });
    });
  }
}

/** Blocks the caller after an abusive call so the next call is hung up. */
export async function blockLiveCaller(context: DomainContext, input: { businessId: string; callId: string }) {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const call = (await tx.select({ contactId: calls.contactId }).from(calls).where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId))).limit(1))[0];
    if (!call?.contactId) return;
    await tx.update(contacts).set({ operatorBlockedAt: new Date(), updatedAt: new Date() }).where(and(eq(contacts.id, call.contactId), eq(contacts.businessId, input.businessId)));
  });
}

// These transfers have a callback request already, a queued check that saves one, or somebody who answered.
const HANDLED_TRANSFER_STATES = ["preparing", "submitted", "timed_out", "outcome_unknown", "unanswered", "unconfirmed", "completed"];

/**
 * Asks the team to call back someone whose phone call dropped. It runs before the
 * call is closed, so a crash in between repeats it instead of losing the caller,
 * and its key keeps it to one request and one alert.
 */
async function saveDroppedCallFollowUp(context: DomainContext, input: { businessId: string; callId: string }): Promise<void> {
  const call = await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => (await tx.select({ conversationId: calls.conversationId, transferState: calls.transferState, callerPhone: contacts.phone })
    .from(calls).leftJoin(contacts, eq(contacts.id, calls.contactId))
    .where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId), eq(calls.transport, "voice"), isNull(calls.endedAt))).limit(1))[0]);
  if (!call || HANDLED_TRANSFER_STATES.includes(call.transferState ?? "")) return;
  await takeMessageForStaff(context, {
    ...input,
    channel: "voice",
    message: "This call was cut off before it finished. Please call them back.",
    dedupeKey: `call:${input.callId}:dropped`,
    automatic: true,
    ...(call.callerPhone ? { callbackPhone: call.callerPhone } : {}),
    ...(call.conversationId ? { conversationId: call.conversationId } : {}),
  });
}

/**
 * Finalizes the call once: status, duration, billable minutes (calls under 10
 * seconds and spam aren't billed) and the GPT-Live cost. `seconds` is the
 * session length OpenAI reports, which is what it bills us for.
 */
/**
 * `seconds` is what OpenAI bills, which can include a minimum. `measuredSeconds`
 * is how long the call ran; the short-call exemption uses the shorter of the two,
 * so an abandoned call isn't charged OpenAI's minimum.
 */
export async function finishLiveCall(context: DomainContext, input: { businessId: string; callId: string; seconds: number; measuredSeconds?: number; end: LiveCallEnd; endedAt?: Date; channel?: "voice" | "web_voice"; /** The conversation was already closing, so a lost connection cut nothing off. */ closing?: boolean }) {
  const seconds = Math.max(0, input.seconds);
  const channel = input.channel ?? "voice";
  const status = input.end === "transferred" ? "transferred" : input.end === "blocked_contact" ? "blocked" : "completed";
  const costUsd = (seconds / 60) * LIVE_PRICING.usdPerMinute;
  if ((input.end === "connection_lost" || input.end === "session_expired") && !input.closing && channel === "voice") await saveDroppedCallFollowUp(context, { businessId: input.businessId, callId: input.callId });
  const completed = await completeCall(context, {
    businessId: input.businessId,
    callId: input.callId,
    status,
    endedAt: (input.endedAt ?? new Date()).toISOString(),
    disposition: DISPOSITIONS[input.end],
    providerDurationSeconds: Math.ceil(seconds),
    mediaDurationSeconds: Math.max(0, input.measuredSeconds ?? seconds),
    providerCostUsd: costUsd,
    onCompleted: async (tx) => {
      // A dropped call may have a recording even when nobody reported how long it ran.
      if (seconds > 0 || input.end === "connection_lost") await enqueueLiveRecordingInTransaction(tx, { businessId: input.businessId, callId: input.callId, durationMs: Math.round((input.measuredSeconds ?? seconds) * 1_000), attempt: 0 });
      if (seconds === 0) return;
      // Twilio bills the SIP leg separately. Ask the worker to find that call and
      // record Twilio's price, which Twilio publishes a few minutes after hangup.
      if (channel === "voice") await enqueueOutbox(tx, { topic: "call.syncPrice", businessId: input.businessId, aggregateType: "call", aggregateId: input.callId, dedupeKey: `call:${input.callId}:live-price`, availableAt: new Date(Date.now() + 5 * 60_000), payload: { callId: input.callId, providerCallStatus: "completed" } });
      await recordUnitEconomicsEventInTransaction(tx, {
        businessId: input.businessId,
        eventKey: `voice_ai:live_session:${input.callId}`,
        eventKind: "voice_ai",
        channel,
        costUsd,
        quantity: seconds,
        quantityUnit: "second",
        provider: "openai",
        model: "gpt-live-1",
        operation: "live_session",
        pricingVersion: LIVE_PRICING.version,
        pricingSource: LIVE_PRICING.source,
        pricingEffectiveDate: LIVE_PRICING.effectiveDate,
        pricingRates: { usdPerMinute: LIVE_PRICING.usdPerMinute },
        callId: input.callId,
      });
    },
  });
  // No-op unless the call belongs to a prospect demo.
  if (completed) await recordProspectDemoCallOutcome(context, { businessId: input.businessId, callId: input.callId, status, disposition: DISPOSITIONS[input.end], providerDurationSeconds: Math.ceil(seconds) });
  return completed;
}
