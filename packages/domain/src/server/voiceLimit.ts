import { and, eq, gte, inArray, sql } from "drizzle-orm";

import { billingUsageEvents, billingUsageMonths, calls, operationalIncidents, tenantOperationalLimits, withDispatcherTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";

import { recordOperationalIncident } from "./operationalMonitoring";
import { periodKeyFor } from "./usage";

/** Identifies a client's open request, so asking twice never opens a second one. */
export const VOICE_LIMIT_REQUEST = { service: "tenant_operations", provider: "lmc", category: "call_limit_increase_requested", fingerprintKey: "current" } as const;

/**
 * Whether the next caller would be turned away for the rest of the month. Reads
 * the same limits as `reserveUsageInTransaction` and `admit_operational_voice_call`.
 */
export async function isVoiceLimitReachedInTransaction(tx: DatabaseTransaction, input: { businessId: string; now?: Date }): Promise<boolean> {
  const now = input.now ?? new Date();
  const periodKey = periodKeyFor(now);
  const [limit] = await tx.select().from(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, input.businessId)).limit(1);
  const enforced = limit?.limitBehavior === "block_new_calls";

  if (enforced && !limit.unlimitedVoiceCalls && limit.voiceCallCountLimit !== null) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const [used] = await tx.select({ count: sql<number>`count(*)::int` }).from(calls)
      .where(and(eq(calls.businessId, input.businessId), gte(calls.startedAt, monthStart), eq(calls.billingExcluded, false)));
    if (Number(used?.count ?? 0) >= limit.voiceCallCountLimit) return true;
  }
  // An allowance set by an operator replaces the plan's included minutes.
  if (limit?.unlimitedVoiceMinutes) return false;
  if (limit && limit.voiceMinutesLimit !== null) {
    if (!enforced) return false;
    const [used] = await tx.select({ seconds: sql<number>`coalesce(sum(greatest(${billingUsageEvents.quantity}, 0)), 0)::float` }).from(billingUsageEvents)
      .where(and(eq(billingUsageEvents.businessId, input.businessId), eq(billingUsageEvents.periodKey, periodKey), eq(billingUsageEvents.usageKind, "voice_seconds"), eq(billingUsageEvents.isFinal, true)));
    return Number(used?.seconds ?? 0) >= limit.voiceMinutesLimit * 60;
  }
  const [month] = await tx.select({ blocked: billingUsageMonths.voiceBlocked }).from(billingUsageMonths)
    .where(and(eq(billingUsageMonths.businessId, input.businessId), eq(billingUsageMonths.periodKey, periodKey))).limit(1);
  return month?.blocked === true;
}

/** Puts the client's request in the operator console, which also emails the operator. */
export async function requestVoiceLimitIncrease(context: { dispatcher: Database }, input: { businessId: string }): Promise<void> {
  await recordOperationalIncident({ db: context.dispatcher }, {
    ...VOICE_LIMIT_REQUEST, businessId: input.businessId, severity: "error",
    description: "This client asked for a higher call limit. This month's limit is used up, so new callers are being turned away. Raise it under Operational limits.",
  });
}

export async function hasOpenVoiceLimitRequest(context: { dispatcher: Database }, input: { businessId: string }): Promise<boolean> {
  return await withDispatcherTransaction(context.dispatcher, async (tx) => {
    const [open] = await tx.select({ id: operationalIncidents.id }).from(operationalIncidents)
      .where(and(eq(operationalIncidents.businessId, input.businessId), eq(operationalIncidents.category, VOICE_LIMIT_REQUEST.category), inArray(operationalIncidents.status, ["open", "acknowledged"]))).limit(1);
    return Boolean(open);
  });
}
