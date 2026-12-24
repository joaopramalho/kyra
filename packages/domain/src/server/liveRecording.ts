import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { calls, enqueueOutbox, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";

import type { DomainContext } from "./context";

export type LiveRecordingRequest = { businessId: string; callId: string; durationMs: number; attempt: number };

const FIRST_ATTEMPT_DELAY_MS = 5_000;

/** Queues a durable copy of the recording OpenAI holds, so a worker restart can't lose it. */
export async function enqueueLiveRecordingInTransaction(tx: DatabaseTransaction, input: LiveRecordingRequest & { delayMs?: number }): Promise<void> {
  await enqueueOutbox(tx, {
    topic: "call.saveRecording",
    businessId: input.businessId,
    aggregateType: "call",
    aggregateId: input.callId,
    dedupeKey: `call:${input.callId}:recording:${input.attempt}`,
    payload: { callId: input.callId, durationMs: input.durationMs, attempt: input.attempt },
    availableAt: new Date(Date.now() + (input.delayMs ?? FIRST_ATTEMPT_DELAY_MS)),
  });
}

export async function enqueueLiveRecording(context: DomainContext, input: LiveRecordingRequest & { delayMs?: number }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await enqueueLiveRecordingInTransaction(tx, input));
}

/** The OpenAI session whose recording still has to be copied, or null when it's saved or there is none. */
export async function loadUnsavedLiveRecording(context: DomainContext, input: { businessId: string; callId: string }): Promise<{ sessionId: string } | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const [call] = await tx.select({ sessionId: calls.providerCallId }).from(calls)
      .where(and(eq(calls.id, input.callId), eq(calls.businessId, input.businessId), eq(calls.provider, "openai_live"), isNotNull(calls.endedAt), isNull(calls.recordingObjectId))).limit(1);
    return call ?? null;
  });
}
