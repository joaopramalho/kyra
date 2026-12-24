import { enqueueLiveTransferCheck, getCachedBusinessSnapshot, judgeTransferLeg, loadUnsettledLiveTransfer, settleLiveTransfer, type DomainContext, type LiveTransferSettlement, type TransferLeg } from "@lobbystack/domain";
import type { TwilioProvider } from "@lobbystack/providers";

export type TransferLegFinder = Pick<TwilioProvider, "findTransferLeg">;

const MINUTE_MS = 60_000;
// The worker holding the call follows the transfer until the call ends. Phone
// calls stop at 30 minutes, so past this the record is stale.
const LIVE_CALL_LIMIT_MS = 45 * MINUTE_MS;
// Twilio lists the transfer within seconds. Allow for a provider outage.
const LOOKUP_LIMIT_MS = 10 * MINUTE_MS;
const RINGING_LIMIT_MS = 15 * MINUTE_MS;

export function createTransferLookup(twilio: Partial<TransferLegFinder> | undefined, trunkSid = process.env.TWILIO_SIP_TRUNK_SID?.trim()) {
  if (!twilio?.findTransferLeg || !trunkSid) return undefined;
  return async (input: { startedAt: Date; callerPhone?: string; destination: string }): Promise<TransferLeg | undefined> => await twilio.findTransferLeg!({
    trunkSid, near: input.startedAt, destination: input.destination, ...(input.callerPhone ? { from: input.callerPhone } : {}),
  });
}

/** Finds out, after the caller has left the receptionist, whether anyone answered. */
export async function checkLiveTransfer(domain: DomainContext, lookup: ReturnType<typeof createTransferLookup>, input: { businessId: string; callId: string; requestedAt: Date; attempt: number; connected?: boolean }): Promise<"settled" | "waiting" | "skipped"> {
  const call = { businessId: input.businessId, callId: input.callId };
  const transfer = await loadUnsettledLiveTransfer(domain, call);
  if (!transfer) return "skipped";
  const age = Date.now() - input.requestedAt.getTime();
  const wait = async (connected = false) => {
    await enqueueLiveTransferCheck(domain, { ...call, requestedAt: input.requestedAt, attempt: input.attempt + 1, delayMs: age < 3 * MINUTE_MS ? 20_000 : MINUTE_MS, ...(connected ? { connected } : {}) });
    return "waiting" as const;
  };
  const settle = async (settlement: LiveTransferSettlement) => {
    const settled = await settleLiveTransfer(domain, { ...call, settlement });
    console.info(JSON.stringify({ event: "live.transfer.settled", ...call, outcome: settlement.kind, reason: settlement.kind === "unanswered" ? settlement.reason : undefined, attempt: input.attempt, settled }));
    return settled ? "settled" as const : "skipped" as const;
  };
  if (!transfer.ended && age < LIVE_CALL_LIMIT_MS) return await wait();

  let leg: TransferLeg | undefined;
  if (lookup) {
    try {
      const destination = (await getCachedBusinessSnapshot(domain, { businessId: input.businessId }))?.transferPolicy.transferNumber;
      if (destination) leg = await lookup({ startedAt: transfer.startedAt, destination, ...(transfer.callerPhone ? { callerPhone: transfer.callerPhone } : {}) });
    } catch (error) {
      console.warn(JSON.stringify({ event: "live.transfer.lookup_failed", ...call, attempt: input.attempt, errorName: error instanceof Error ? error.name : "Error" }));
    }
  }
  if (!leg) return lookup && age < LOOKUP_LIMIT_MS ? await wait() : await settle({ kind: "unconfirmed" });
  const verdict = judgeTransferLeg(leg);
  if (verdict.kind === "answered" || verdict.kind === "unanswered") return await settle(verdict);
  // Still talking a full check later, so it's a conversation and not voicemail picking up.
  if (verdict.kind === "connected") return input.connected ? await settle({ kind: "answered" }) : await wait(true);
  return age < RINGING_LIMIT_MS ? await wait() : await settle({ kind: "unconfirmed" });
}
