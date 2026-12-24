import { and, eq, inArray } from "drizzle-orm";
import { calls, contacts, enqueueOutbox, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";

import type { DomainContext } from "./context";
import { takeMessageForStaff } from "./receptionistActions";
import { setTransferState } from "./voice";

/** The phone network's record of the call it placed to the business's own number. */
export type TransferLeg = { status: string; durationSeconds: number | null };

export type UnansweredTransferReason = "no_answer" | "busy" | "failed" | "short";
export type TransferLegVerdict = { kind: "answered" } | { kind: "connected" } | { kind: "ringing" } | { kind: "unanswered"; reason: UnansweredTransferReason };

// Shorter than this is a voicemail greeting or a wrong pickup, not a conversation.
const SHORT_TRANSFER_SECONDS = 15;
const FIRST_CHECK_DELAY_MS = 30_000;
// A transfer stays open until one of these is replaced by what really happened.
const UNSETTLED_STATES = ["requested", "preparing", "submitted", "timed_out", "outcome_unknown"];

export function judgeTransferLeg(leg: TransferLeg): TransferLegVerdict {
  switch (leg.status) {
    case "completed": return (leg.durationSeconds ?? 0) >= SHORT_TRANSFER_SECONDS ? { kind: "answered" } : { kind: "unanswered", reason: "short" };
    case "in-progress": return { kind: "connected" };
    case "busy": return { kind: "unanswered", reason: "busy" };
    case "no-answer": return { kind: "unanswered", reason: "no_answer" };
    case "failed":
    case "canceled": return { kind: "unanswered", reason: "failed" };
    default: return { kind: "ringing" };
  }
}

export type LiveTransferCheck = { businessId: string; callId: string; requestedAt: Date; attempt: number; connected?: boolean };

/** Queues a durable look at the transfer, so a worker restart can't lose the caller. */
export async function enqueueLiveTransferCheckInTransaction(tx: DatabaseTransaction, input: LiveTransferCheck & { delayMs?: number }): Promise<void> {
  await enqueueOutbox(tx, {
    topic: "call.checkTransfer",
    businessId: input.businessId,
    aggregateType: "call",
    aggregateId: input.callId,
    dedupeKey: `call:${input.callId}:transfer-check:${input.attempt}`,
    payload: { callId: input.callId, requestedAt: input.requestedAt.toISOString(), attempt: input.attempt, ...(input.connected ? { connected: true } : {}) },
    availableAt: new Date(Date.now() + (input.delayMs ?? FIRST_CHECK_DELAY_MS)),
  });
}

export async function enqueueLiveTransferCheck(context: DomainContext, input: LiveTransferCheck & { delayMs?: number }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await enqueueLiveTransferCheckInTransaction(tx, input));
}

export type UnsettledLiveTransfer = { startedAt: Date; ended: boolean; callerPhone?: string; conversationId?: string };

/** The call behind a transfer nobody has settled yet, or null when there is nothing left to do. */
export async function loadUnsettledLiveTransfer(context: DomainContext, input: { businessId: string; callId: string }): Promise<UnsettledLiveTransfer | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [call] = await tx.select({ startedAt: calls.startedAt, endedAt: calls.endedAt, conversationId: calls.conversationId, callerPhone: contacts.phone })
      .from(calls).leftJoin(contacts, eq(contacts.id, calls.contactId))
      .where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId), inArray(calls.transferState, UNSETTLED_STATES))).limit(1);
    if (!call) return null;
    return {
      startedAt: call.startedAt,
      ended: call.endedAt !== null,
      ...(call.conversationId ? { conversationId: call.conversationId } : {}),
      ...(call.callerPhone?.startsWith("+") ? { callerPhone: call.callerPhone } : {}),
    };
  });
}

const UNANSWERED_MESSAGES: Record<UnansweredTransferReason | "unconfirmed", string> = {
  no_answer: "This caller was transferred to your team, but nobody picked up. Please call them back.",
  busy: "This caller was transferred to your team, but the line was busy. Please call them back.",
  failed: "This caller was transferred to your team, but the call couldn't be connected. Please call them back.",
  short: "This caller was transferred to your team, but that call ended within seconds, so they may have reached voicemail. Please call them back.",
  unconfirmed: "This caller was transferred to your team, but we couldn't confirm that anyone picked up. If you didn't speak with them, please call them back.",
};

export type LiveTransferSettlement = { kind: "answered" } | { kind: "unanswered"; reason: UnansweredTransferReason } | { kind: "unconfirmed" };

/**
 * Records what happened to a transfer. Unless someone answered, it first saves a
 * callback request and alerts the team, so a crash in between repeats the
 * request instead of losing it. Returns false when it was already settled.
 */
export async function settleLiveTransfer(context: DomainContext, input: { businessId: string; callId: string; settlement: LiveTransferSettlement }): Promise<boolean> {
  const { settlement, ...call } = input;
  const open = await loadUnsettledLiveTransfer(context, call);
  if (!open) return false;
  if (settlement.kind !== "answered") {
    await takeMessageForStaff(context, {
      ...call,
      channel: "voice",
      dedupeKey: `call:${input.callId}:transfer-unanswered`,
      message: UNANSWERED_MESSAGES[settlement.kind === "unanswered" ? settlement.reason : "unconfirmed"],
      ...(settlement.kind === "unanswered" ? { urgency: "urgent" } : {}),
      ...(open.callerPhone ? { callbackPhone: open.callerPhone } : {}),
      ...(open.conversationId ? { conversationId: open.conversationId } : {}),
    });
  }
  const transferState = settlement.kind === "answered" ? "completed" : settlement.kind;
  if (!await setTransferState(context, { ...call, transferState, expectedStates: UNSETTLED_STATES })) return false;
  if (settlement.kind === "unconfirmed") return true;
  // A call still running gets its ending when it finishes.
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [row] = await tx.select({ endedAt: calls.endedAt, disposition: calls.disposition }).from(calls).where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId))).limit(1).for("update");
    if (!row?.endedAt) return;
    if (settlement.kind === "answered") await tx.update(calls).set({ status: "transferred", disposition: "transferred", updatedAt: new Date() }).where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId)));
    else if (row.disposition === "transfer_outcome_unknown") await tx.update(calls).set({ disposition: "transfer_no_answer", updatedAt: new Date() }).where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId)));
  });
  return true;
}
