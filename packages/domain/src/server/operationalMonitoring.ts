import { createHash } from "node:crypto";
import { and,desc,eq,gte,inArray,isNull,lt,lte,ne,or,sql } from "drizzle-orm";
import { billingTransactions,calendarConnections,calls,operationalAlertDeliveries,operationalIncidents,outboxMessages,platformAdminAuditEvents,providerEvents,stripeWebhookEvents,tenantOperationalLimits,unitEconomicsEvents,workerHeartbeats,withBusinessTransaction,withDispatcherTransaction,type Database,type DatabaseTransaction } from "@lobbystack/db";
import { requirePlatformAdmin } from "../authz";
import { MAX_CALL_RESERVATION_SECONDS } from "./usage";
import { isVoiceLimitReachedInTransaction,VOICE_LIMIT_REQUEST } from "./voiceLimit";

type Context = { db: Database; now?: () => Date };
type OperationalScannerContext = { worker: Context; dispatcher: Context; now?: () => Date };
export type WorkerHeartbeatInput = {
  workerInstanceId: string; role: string; service: string; startedAt: Date; ready: boolean;
  deploymentId?: string | null; replicaId?: string | null;
  redisReady: boolean; databaseReady: boolean; storageReady: boolean; activeJobs: number;
  lastJobStartedAt: Date | null; lastJobCompletedAt: Date | null; staleAfterSeconds?: number;
};
export type OperationalIncidentInput = {
  businessId?: string | null; service: string; provider?: string | null;
  severity: "info" | "warning" | "error" | "critical"; category: string;
  description: string; correlationId?: string | null; fingerprintKey?: string;
};

export type OperationalAlertThresholds = {
  cooldownMinutes: number;
  repeatedCallFailures: number;
  repeatedCallWindowMinutes: number;
  repeatedJobFailures: number;
  staleCallMinutes: number;
  excessiveProviderCostPercentOfRevenue: number;
};

export function calendarRequiresReauthorization(input: { status: string; expiresAt: Date | null; hasRefreshToken: boolean }, now = new Date()) {
  if (["disconnected", "expired", "revoked"].includes(input.status)) return true;
  return !input.hasRefreshToken && input.expiresAt !== null && input.expiresAt < now;
}

function fingerprint(input: Pick<OperationalIncidentInput, "businessId" | "provider" | "service" | "category" | "fingerprintKey">) {
  const key = [input.businessId ?? "global", input.provider ?? input.service, input.service, input.category, input.fingerprintKey ?? ""].join(":");
  return createHash("sha256").update(key).digest("hex");
}

function sanitizeIncidentDescription(value: string) {
  return value.replaceAll(/[\r\n\t]+/g, " ")
    .replaceAll(/(authorization\s*[:=]\s*bearer\s+)[A-Za-z0-9._~+/-]+/gi, "$1[redacted]")
    .replaceAll(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*)[^\s,;]+/gi, "$1[redacted]")
    .slice(0, 500) || "Operational failure recorded.";
}

export async function recordOperationalIncidentInTransaction(tx: DatabaseTransaction, input: OperationalIncidentInput, now = new Date()) {
  const description = sanitizeIncidentDescription(input.description);
  const key = fingerprint(input);
  const [row] = await tx.insert(operationalIncidents).values({
    businessId: input.businessId ?? null, service: input.service.slice(0, 120), provider: input.provider?.slice(0, 80) ?? null,
    severity: input.severity, category: input.category.slice(0, 120), description,
    correlationId: input.correlationId?.slice(0, 255) ?? null, fingerprint: key,
    firstSeenAt: now, lastSeenAt: now, occurrenceCount: 1, status: "open", createdAt: now, updatedAt: now,
  }).onConflictDoUpdate({
    target: operationalIncidents.fingerprint,
    targetWhere: sql`${operationalIncidents.status} in ('open','acknowledged')`,
    set: { lastSeenAt: now, occurrenceCount: sql`${operationalIncidents.occurrenceCount} + 1`, severity: input.severity, description, correlationId: input.correlationId?.slice(0, 255) ?? null, updatedAt: now },
  }).returning({ id: operationalIncidents.id });
  return row?.id ?? null;
}

export async function resolveOperationalIncident(context: Context, input: Pick<OperationalIncidentInput, "businessId" | "provider" | "service" | "category" | "fingerprintKey">) {
  const key = fingerprint(input);
  const now = context.now?.() ?? new Date();
  return await withDispatcherTransaction(context.db, async (tx) => await tx.update(operationalIncidents)
    .set({ status: "resolved", resolvedAt: now, resolvedByUserId: null, updatedAt: now })
    .where(and(eq(operationalIncidents.fingerprint, key), inArray(operationalIncidents.status, ["open", "acknowledged"]))));
}

function clampThreshold(value: number, fallback: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;
}

const JOB_FAILURE_QUIET_MS = 6 * 60 * 60_000;

const OUTBOX_DELAY_MS = 5 * 60_000;
const OUTBOX_DEAD_LETTER_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** Emails, texts and calendar changes wait in the outbox. A stuck or abandoned one never reaches the customer. */
async function scanOutbox(context: Context, now: Date, resolveIfOpen: (incident: Parameters<typeof resolveOperationalIncident>[1]) => Promise<void>) {
  const [waiting] = await withDispatcherTransaction(context.db, async (tx) => await tx.select({
    delayed: sql<number>`(count(*) filter (where ${outboxMessages.deadLetteredAt} is null and ${outboxMessages.availableAt} < ${new Date(now.getTime() - OUTBOX_DELAY_MS)}))::int`,
    abandoned: sql<number>`(count(*) filter (where ${outboxMessages.deadLetteredAt} >= ${new Date(now.getTime() - OUTBOX_DEAD_LETTER_WINDOW_MS)}))::int`,
    topics: sql<string | null>`string_agg(distinct ${outboxMessages.topic}, ', ') filter (where ${outboxMessages.deadLetteredAt} >= ${new Date(now.getTime() - OUTBOX_DEAD_LETTER_WINDOW_MS)})`,
  }).from(outboxMessages).where(isNull(outboxMessages.publishedAt)));
  const outbox = { service: "outbox", provider: "background_queue" };
  const delayed = { ...outbox, category: "outbox_delayed", fingerprintKey: "delayed" };
  if (waiting?.delayed) await recordOperationalIncident(context, { ...delayed, severity: "critical", description: `${waiting.delayed} queued message(s) are more than 5 minutes late. Check Redis and the worker.` });
  else await resolveIfOpen(delayed);
  const abandoned = { ...outbox, category: "outbox_dead_lettered", fingerprintKey: "dead-lettered" };
  if (waiting?.abandoned) await recordOperationalIncident(context, { ...abandoned, severity: "error", description: `${waiting.abandoned} queued message(s) failed every attempt in the last 7 days and were not delivered: ${waiting.topics}.` });
  else await resolveIfOpen(abandoned);
}

const CONCURRENCY_WINDOW_MS = 24 * 60 * 60_000;
const RETENTION_BATCH = 5_000;
const HISTORY_RETENTION_MS = 365 * 24 * 60 * 60_000;
/** Screen refreshes and snapshot rebuilds. Every other topic keeps its row, because its key prevents a second email, text or charge. */
const DISPOSABLE_TOPICS = ["realtime.publish", "snapshot.refresh"];

/** Clears one batch of history nobody reads any more. Call it regularly. */
export async function pruneOperationalHistory(context: Context): Promise<{ outbox: number; alerts: number; incidents: number }> {
  const now = context.now?.() ?? new Date();
  const historyCutoff = new Date(now.getTime() - HISTORY_RETENTION_MS);
  return await withDispatcherTransaction(context.db, async (tx) => {
    const outbox = await tx.delete(outboxMessages).where(inArray(outboxMessages.id, tx.select({ id: outboxMessages.id }).from(outboxMessages)
      .where(and(inArray(outboxMessages.topic, DISPOSABLE_TOPICS), lt(outboxMessages.publishedAt, new Date(now.getTime() - 7 * 24 * 60 * 60_000)))).limit(RETENTION_BATCH).for("update", { skipLocked: true })));
    const alerts = await tx.delete(operationalAlertDeliveries).where(inArray(operationalAlertDeliveries.id, tx.select({ id: operationalAlertDeliveries.id }).from(operationalAlertDeliveries)
      .where(and(lt(operationalAlertDeliveries.createdAt, historyCutoff), or(eq(operationalAlertDeliveries.status, "sent"), gte(operationalAlertDeliveries.attemptCount, 8)))).limit(RETENTION_BATCH).for("update", { skipLocked: true })));
    const incidents = await tx.delete(operationalIncidents).where(inArray(operationalIncidents.id, tx.select({ id: operationalIncidents.id }).from(operationalIncidents)
      .where(and(eq(operationalIncidents.status, "resolved"), lt(operationalIncidents.resolvedAt, historyCutoff),
        sql`not exists (select 1 from ${operationalAlertDeliveries} where ${operationalAlertDeliveries.incidentId} = ${operationalIncidents.id})`)).limit(RETENTION_BATCH).for("update", { skipLocked: true })));
    return { outbox: outbox.rowCount ?? 0, alerts: alerts.rowCount ?? 0, incidents: incidents.rowCount ?? 0 };
  });
}

/** The most calls that were in progress together since `since`. A record nobody closed counts for one call's longest length. */
async function peakSimultaneousCalls(tx: DatabaseTransaction, input: { businessId: string; since: Date }) {
  const { rows } = await tx.execute<{ peak: number }>(sql`
    select coalesce(max(together.total), 0)::int as peak
    from public.calls c
    cross join lateral (
      select count(*) as total from public.calls other
      where other.business_id = c.business_id and other.status <> 'blocked'
        and other.started_at <= c.started_at and other.started_at > c.started_at - make_interval(secs => ${MAX_CALL_RESERVATION_SECONDS})
        and (other.id = c.id or other.ended_at is null or other.ended_at > c.started_at)
    ) together
    where c.business_id = ${input.businessId} and c.status <> 'blocked' and c.started_at >= ${input.since}`);
  return Number(rows[0]?.peak ?? 0);
}

/** Periodic bounded sampler. It only records incidents; it never changes customer state. */
export async function scanOperationalAlertTriggers(context: OperationalScannerContext, input: {
  businessIds: readonly string[];
  thresholds?: Partial<OperationalAlertThresholds>;
  adminBaseUrl?: string;
}) {
  const thresholds = {
    cooldownMinutes: clampThreshold(input.thresholds?.cooldownMinutes ?? 30, 30, 5, 1440),
    repeatedCallFailures: clampThreshold(input.thresholds?.repeatedCallFailures ?? 5, 5, 2, 100),
    repeatedCallWindowMinutes: clampThreshold(input.thresholds?.repeatedCallWindowMinutes ?? 15, 15, 1, 1440),
    repeatedJobFailures: clampThreshold(input.thresholds?.repeatedJobFailures ?? 3, 3, 2, 100),
    staleCallMinutes: clampThreshold(input.thresholds?.staleCallMinutes ?? 30, 30, 5, 1440),
    excessiveProviderCostPercentOfRevenue: clampThreshold(input.thresholds?.excessiveProviderCostPercentOfRevenue ?? 50, 50, 1, 1000),
  };
  const now = context.now?.() ?? context.worker.now?.() ?? context.dispatcher.now?.() ?? new Date();
  const period = now.toISOString().slice(0, 7);
  const lastPeriod = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const businessIds = [...new Set(input.businessIds)].slice(0, 1000);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const monthEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const stripeRevenue = await withDispatcherTransaction(context.dispatcher.db, async (tx) => {
    const { rows } = await tx.execute<{ business_id: string; net_usd_cents: string; non_usd: boolean }>(sql`
      select * from app.dispatcher_stripe_revenue(array[${sql.join(businessIds.map((id) => sql`${id}`), sql`, `)}]::uuid[], ${monthStart}, ${monthEnd})`);
    return new Map(rows.map((row) => [row.business_id, row]));
  });
  // Almost every check below finds nothing wrong, so only close what is open.
  const openFingerprints = new Set((await withDispatcherTransaction(context.dispatcher.db, async (tx) => await tx.select({ fingerprint: operationalIncidents.fingerprint }).from(operationalIncidents).where(inArray(operationalIncidents.status, ["open", "acknowledged"])))).map((row) => row.fingerprint));
  const resolveIfOpen = async (incident: Parameters<typeof resolveOperationalIncident>[1]) => {
    if (openFingerprints.has(fingerprint(incident))) await resolveOperationalIncident(context.dispatcher, incident);
  };
  let examined = 0;
  for (const businessId of businessIds) {
    const observed = await withBusinessTransaction(context.worker.db, { businessId, actorType: "worker" }, async (tx) => {
      const recentCallCutoff = new Date(now.getTime() - thresholds.repeatedCallWindowMinutes * 60_000);
      const staleCallCutoff = new Date(now.getTime() - thresholds.staleCallMinutes * 60_000);
      const [limit] = await tx.select().from(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, businessId)).limit(1);
      const callsMonth = await tx.select({ count: sql<number>`count(*)::int`, minutes: sql<number>`coalesce(sum(${calls.providerDurationSeconds}),0)::float / 60` }).from(calls).where(and(eq(calls.businessId, businessId), gte(calls.startedAt, monthStart), lt(calls.startedAt, monthEnd), eq(calls.billingExcluded, false), sql`${calls.status} <> 'blocked'`));
      const failedCalls = await tx.select({ count: sql<number>`count(*)::int` }).from(calls).where(and(eq(calls.businessId, businessId), gte(calls.startedAt, recentCallCutoff), sql`(${calls.status} in ('failed','busy','no_answer','undelivered') or ${calls.disposition} in ('connection_lost','setup_failed'))`));
      const staleCalls = await tx.select({ count: sql<number>`count(*)::int` }).from(calls).where(and(eq(calls.businessId, businessId), isNull(calls.endedAt), lt(calls.startedAt, staleCallCutoff), sql`${calls.status} <> 'blocked'`, sql`(${calls.providerReconciledAt} is null or ${calls.providerReconciledAt} < ${new Date(now.getTime() - 5 * 60_000)} or ${calls.providerReconciliationStatus} not in ('queued','ringing','initiated','accepted','in-progress'))`));
      const calendars = await tx.select({ id: calendarConnections.id, staffId: calendarConnections.staffId, status: calendarConnections.status, expiresAt: calendarConnections.tokenExpiresAt, hasRefreshToken: sql<boolean>`${calendarConnections.encryptedRefreshToken} is not null`, lastSyncedAt: calendarConnections.lastSyncedAt, lastSyncError: calendarConnections.lastSyncError }).from(calendarConnections).where(eq(calendarConnections.businessId, businessId));
      const monthEvents = await tx.select({ kind: unitEconomicsEvents.eventKind, cost: unitEconomicsEvents.costUsd }).from(unitEconomicsEvents).where(and(eq(unitEconomicsEvents.businessId, businessId), gte(unitEconomicsEvents.occurredAt, monthStart)));
      const [revenue] = await tx.select({
        cents: sql<number>`coalesce(sum(case when lower(${billingTransactions.currency}) = 'usd' then
          case when ${billingTransactions.kind} = 'refund' then -abs(${billingTransactions.amountCents}) else ${billingTransactions.amountCents} end
          end),0)::float`,
        nonUsd: sql<boolean>`bool_or(lower(${billingTransactions.currency}) <> 'usd')`,
        count: sql<number>`count(*)::int`,
      }).from(billingTransactions).where(and(eq(billingTransactions.businessId, businessId),
        inArray(billingTransactions.kind, ["order", "refund"]), inArray(billingTransactions.status, ["paid", "succeeded", "completed", "refunded"]),
        gte(billingTransactions.occurredAt, monthStart), lt(billingTransactions.occurredAt, monthEnd)));
      const failedWebhooks = await tx.select({ count: sql<number>`count(*)::int` }).from(providerEvents).where(and(eq(providerEvents.provider, "polar"), eq(providerEvents.businessId, businessId), inArray(providerEvents.status, ["failed", "retrying", "received"]), lt(providerEvents.createdAt, new Date(now.getTime() - 10 * 60_000)), gte(providerEvents.updatedAt, new Date(now.getTime() - 24 * 60 * 60_000))));
      return {
        limit,
        peakCalls: limit?.maxConcurrentCalls ? await peakSimultaneousCalls(tx, { businessId, since: new Date(now.getTime() - CONCURRENCY_WINDOW_MS) }) : 0,
        voiceLimitReached: await isVoiceLimitReachedInTransaction(tx, { businessId, now }),
        callCount: Number(callsMonth[0]?.count ?? 0),
        voiceMinutes: Number(callsMonth[0]?.minutes ?? 0),
        failedCallCount: Number(failedCalls[0]?.count ?? 0),
        staleCallCount: Number(staleCalls[0]?.count ?? 0),
        calendars,
        monthEvents,
        revenueUsd: revenue?.nonUsd || stripeRevenue.get(businessId)?.non_usd || (!revenue?.count && !stripeRevenue.has(businessId))
          ? null : (Number(revenue?.cents ?? 0) + Number(stripeRevenue.get(businessId)?.net_usd_cents ?? 0)) / 100,
        failedWebhookCount: Number(failedWebhooks[0]?.count ?? 0),
      };
    });
    examined += 1;
    const report = async (category: string, key: string, severity: OperationalIncidentInput["severity"], description: string, active: boolean, provider = category.startsWith("calendar") ? "google_calendar" : category.startsWith("cost") ? "unit_economics" : "lmc") => {
      const incident = { businessId, service: "tenant_operations", provider, category, severity, description, fingerprintKey: key };
      if (active) await recordOperationalIncident(context.dispatcher, incident);
      else await resolveIfOpen(incident);
    };
    await report("repeated_call_failures", "recent", observed.failedCallCount >= thresholds.repeatedCallFailures ? "error" : "warning", `Repeated call failures: ${observed.failedCallCount} in the last ${thresholds.repeatedCallWindowMinutes} minutes.`, observed.failedCallCount >= thresholds.repeatedCallFailures);
    await report("stale_active_calls", "open_calls", observed.staleCallCount > 0 ? "critical" : "warning", `${observed.staleCallCount} active call record(s) are older than ${thresholds.staleCallMinutes} minutes and may be consuming concurrency slots.`, observed.staleCallCount > 0);
    await report("billing_webhook_failures", "polar:last_day", observed.failedWebhookCount > 0 ? "error" : "warning", `${observed.failedWebhookCount} Polar billing webhook event(s) are marked failed in the last 24 hours.`, observed.failedWebhookCount > 0, "polar");
    for (const metric of [
      { name: "voice_minutes", used: observed.voiceMinutes, allowance: observed.limit?.unlimitedVoiceMinutes ? null : observed.limit?.voiceMinutesLimit },
      { name: "voice_calls", used: observed.callCount, allowance: observed.limit?.unlimitedVoiceCalls ? null : observed.limit?.voiceCallCountLimit },
    ]) {
      const allowance = metric.allowance;
      const pct = allowance && allowance > 0 ? metric.used / allowance * 100 : 0;
      const hasAllowance = allowance !== null && allowance !== undefined && allowance > 0;
      const amount = allowance === null || allowance === undefined ? "no customer-specific allowance" : `${metric.used.toFixed(1)} of ${allowance}`;
      await report("usage_limit_approaching", `${metric.name}:${period}`, "warning", `${metric.name.replaceAll("_", " ")} usage is ${amount} (${pct.toFixed(0)}%).`, hasAllowance && pct >= (observed.limit?.warningThresholdPercent ?? 80) && pct < 100);
      await report("usage_limit_exceeded", `${metric.name}:${period}`, "error", `${metric.name.replaceAll("_", " ")} usage exceeded its configured allowance (${amount}).`, hasAllowance && pct >= 100);
      // A new month starts from zero, so last month's warning has nothing left to act on.
      for (const category of ["usage_limit_approaching", "usage_limit_exceeded"]) await resolveIfOpen({ businessId, service: "tenant_operations", provider: "lmc", category, fingerprintKey: `${metric.name}:${lastPeriod}` });
    }
    const maxCalls = observed.limit?.maxConcurrentCalls ?? null;
    await report("concurrent_calls_exceeded", "last_day", "warning", `${observed.peakCalls} calls at the same time in the last 24 hours, over the limit of ${maxCalls ?? "none"}.`, maxCalls !== null && observed.peakCalls > maxCalls);
    // A raised limit or a new month answers the client's request.
    if (!observed.voiceLimitReached) await resolveIfOpen({ businessId, ...VOICE_LIMIT_REQUEST });
    for (const calendar of observed.calendars) {
      // A calendar that another one replaced for the same staff member needs nothing from anyone.
      const replaced = calendar.status === "disconnected" && observed.calendars.some((other) => other.status !== "disconnected" && other.staffId === calendar.staffId);
      const disconnected = !replaced && calendarRequiresReauthorization(calendar, now);
      await report("calendar_disconnected", calendar.id, disconnected ? "error" : "warning", "A connected calendar needs attention or reauthorization.", disconnected);
      const syncFailed = Boolean(calendar.lastSyncError);
      await report("calendar_sync_failed", calendar.id, syncFailed ? "error" : "warning", "Calendar synchronization has a recorded failure.", syncFailed);
    }
    const costEvents = observed.monthEvents.filter((event) => ["voice_provider", "sms_provider", "notification_provider", "operator_notification_provider", "voice_ai", "dashboard_ai"].includes(event.kind));
    const costsComplete = costEvents.length > 0 && costEvents.every((event) => event.cost !== null);
    const providerCost = costsComplete ? costEvents.reduce((total, event) => total + (event.cost ?? 0), 0) : null;
    const revenueUsd = observed.revenueUsd;
    const costHigh = providerCost !== null && providerCost > 0 && revenueUsd !== null && (revenueUsd <= 0 || providerCost >= revenueUsd * thresholds.excessiveProviderCostPercentOfRevenue / 100);
    await report("provider_cost_completeness", period, "warning", "Provider cost completeness is partial; reconcile missing events before assessing margin.", observed.callCount > 0 && !costsComplete);
    await report("excessive_provider_cost", period, "critical", `Recorded provider costs reached ${thresholds.excessiveProviderCostPercentOfRevenue}% of collected order revenue.`, costHigh);
  }
  const stripeWebhookFailures = await withDispatcherTransaction(context.dispatcher.db, async (tx) => await tx.select({ count: sql<number>`count(*)::int` }).from(stripeWebhookEvents).where(and(inArray(stripeWebhookEvents.status, ["failed", "received", "processing"]), lt(stripeWebhookEvents.createdAt, new Date(now.getTime() - 10 * 60_000)), gte(stripeWebhookEvents.createdAt, new Date(now.getTime() - 24 * 60 * 60_000)))));
  const stripeFailureCount = Number(stripeWebhookFailures[0]?.count ?? 0);
  const stripeIncident = { service: "commercial_billing", provider: "stripe", category: "billing_webhook_failures", fingerprintKey: "stripe:last_day" };
  if (stripeFailureCount > 0) await recordOperationalIncident(context.dispatcher, { ...stripeIncident, severity: "error", description: `${stripeFailureCount} Stripe billing webhook event(s) are failed or have remained unprocessed for over 10 minutes in the last 24 hours.` });
  else await resolveIfOpen(stripeIncident);
  await scanOutbox(context.dispatcher, now, resolveIfOpen);
  const repeatedJobs = await withDispatcherTransaction(context.dispatcher.db, async (tx) => await tx.select({ businessId: operationalIncidents.businessId, id: operationalIncidents.id, category: operationalIncidents.category, occurrenceCount: operationalIncidents.occurrenceCount }).from(operationalIncidents).where(and(inArray(operationalIncidents.status, ["open", "acknowledged"]), sql`${operationalIncidents.category} like 'job_failed:%'`, gte(operationalIncidents.lastSeenAt, new Date(now.getTime() - 60 * 60_000)))));
  const repeatedJobKeys = repeatedJobs.filter((row) => row.occurrenceCount >= thresholds.repeatedJobFailures);
  for (const incident of repeatedJobKeys) {
    await recordOperationalIncident(context.dispatcher, { businessId: incident.businessId, service: "background_queue", provider: "background_queue", severity: "error", category: "repeated_background_job_failures", description: `Background processing has repeated failures (${incident.occurrenceCount} recorded within the last hour).`, correlationId: incident.id, fingerprintKey: incident.id });
  }
  // Nothing else closes a job failure, so close it once it stops happening.
  await withDispatcherTransaction(context.dispatcher.db, async (tx) => await tx.update(operationalIncidents).set({ status: "resolved", resolvedAt: now, updatedAt: now })
    .where(and(inArray(operationalIncidents.status, ["open", "acknowledged"]), sql`${operationalIncidents.category} like 'job_failed:%'`, lt(operationalIncidents.lastSeenAt, new Date(now.getTime() - JOB_FAILURE_QUIET_MS)))));
  const openRepeated = await withDispatcherTransaction(context.dispatcher.db, async (tx) => await tx.select({ businessId: operationalIncidents.businessId, correlationId: operationalIncidents.correlationId }).from(operationalIncidents).where(and(inArray(operationalIncidents.status, ["open", "acknowledged"]), eq(operationalIncidents.category, "repeated_background_job_failures"))));
  const currentKeys = new Set(repeatedJobKeys.map((incident) => incident.id));
  for (const incident of openRepeated) if (incident.correlationId && !currentKeys.has(incident.correlationId)) await resolveOperationalIncident(context.dispatcher, { businessId: incident.businessId, service: "background_queue", provider: "background_queue", category: "repeated_background_job_failures", fingerprintKey: incident.correlationId });
  return { examined, thresholds };
}

const REMINDER_MS = 24 * 60 * 60_000;

export async function queueOperationalAlertNotifications(context: Context, input: { recipient: string; adminBaseUrl: string; cooldownMinutes?: number; limit?: number }) {
  const recipient = input.recipient.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new Error("A valid internal operations email recipient is required.");
  const baseUrl = new URL(input.adminBaseUrl);
  if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost") throw new Error("Operations admin URL must use HTTPS.");
  const now = context.now?.() ?? new Date();
  const cooldownMinutes = clampThreshold(input.cooldownMinutes ?? 30, 30, 5, 1440);
  const limit = clampThreshold(input.limit ?? 50, 50, 1, 200);
  return await withDispatcherTransaction(context.db, async (tx) => {
    // Only incidents that are due, worst first, so long-running ones can't use
    // up the batch and hide a new problem. Only critical ones repeat at the
    // cooldown; the rest repeat daily, and an acknowledged one stays quiet.
    const active = await tx.select().from(operationalIncidents).where(or(
      and(inArray(operationalIncidents.status, ["open", "acknowledged"]), isNull(operationalIncidents.lastNotificationQueuedAt)),
      and(eq(operationalIncidents.status, "open"), lte(operationalIncidents.lastNotificationQueuedAt, sql`case when ${operationalIncidents.severity} = 'critical' then ${new Date(now.getTime() - cooldownMinutes * 60_000)}::timestamptz else ${new Date(now.getTime() - REMINDER_MS)}::timestamptz end`)),
    ))
      .orderBy(sql`case ${operationalIncidents.severity} when 'critical' then 0 when 'error' then 1 when 'warning' then 2 else 3 end`, operationalIncidents.firstSeenAt).limit(limit).for("update", { skipLocked: true });
    let queued = 0;
    for (const incident of active) {
      const scopeUrl = incident.businessId
        ? new URL(`/internal/clients/${encodeURIComponent(incident.businessId)}`, baseUrl).toString()
        : new URL(`/internal?incident=${encodeURIComponent(incident.id)}`, baseUrl).toString();
      const key = `${incident.id}:opened:${Math.floor(now.getTime() / (cooldownMinutes * 60_000))}`;
      const [delivery] = await tx.insert(operationalAlertDeliveries).values({ incidentId: incident.id, businessId: incident.businessId, eventType: "opened", dedupeKey: key, recipient, subject: `[LMC ${incident.severity.toUpperCase()}] ${incident.category}`, body: `${incident.description}\n\nService: ${incident.service}\nProvider: ${incident.provider ?? "unknown"}\nOccurrences: ${incident.occurrenceCount}\n\nOpen internal operations: ${scopeUrl}`, status: "pending", attemptCount: 0, nextAttemptAt: now, createdAt: now, updatedAt: now }).onConflictDoNothing({ target: operationalAlertDeliveries.dedupeKey }).returning({ id: operationalAlertDeliveries.id });
      if (delivery) queued += 1;
      await tx.update(operationalIncidents).set({ lastNotificationQueuedAt: now, updatedAt: now }).where(eq(operationalIncidents.id, incident.id));
    }
    const recovered = await tx.select().from(operationalIncidents).where(and(eq(operationalIncidents.status, "resolved"), isNull(operationalIncidents.lastRecoveryNotificationQueuedAt), sql`${operationalIncidents.lastNotificationQueuedAt} is not null`))
      .orderBy(operationalIncidents.resolvedAt).limit(limit).for("update", { skipLocked: true });
    for (const incident of recovered) {
      const scopeUrl = incident.businessId
        ? new URL(`/internal/clients/${encodeURIComponent(incident.businessId)}`, baseUrl).toString()
        : new URL(`/internal?incident=${encodeURIComponent(incident.id)}`, baseUrl).toString();
      const key = `${incident.id}:recovery`;
      const [delivery] = await tx.insert(operationalAlertDeliveries).values({ incidentId: incident.id, businessId: incident.businessId, eventType: "recovery", dedupeKey: key, recipient, subject: `[LMC RECOVERED] ${incident.category}`, body: `The operational issue has recovered.\n\nService: ${incident.service}\nProvider: ${incident.provider ?? "unknown"}\nOccurrences: ${incident.occurrenceCount}\n\nOpen internal operations: ${scopeUrl}`, status: "pending", attemptCount: 0, nextAttemptAt: now, createdAt: now, updatedAt: now }).onConflictDoNothing({ target: operationalAlertDeliveries.dedupeKey }).returning({ id: operationalAlertDeliveries.id });
      if (delivery) queued += 1;
      await tx.update(operationalIncidents).set({ lastRecoveryNotificationQueuedAt: now, updatedAt: now }).where(eq(operationalIncidents.id, incident.id));
    }
    return { queued };
  });
}

export async function claimOperationalAlertDelivery(context: Context) {
  const now = context.now?.() ?? new Date();
  return await withDispatcherTransaction(context.db, async (tx) => {
    const [delivery] = await tx.select().from(operationalAlertDeliveries).where(and(
      inArray(operationalAlertDeliveries.status, ["pending", "failed", "sending"]),
      lt(operationalAlertDeliveries.nextAttemptAt, new Date(now.getTime() + 1)),
      sql`(${operationalAlertDeliveries.status} <> 'sending' or ${operationalAlertDeliveries.leaseUntil} < ${now})`,
      lt(operationalAlertDeliveries.attemptCount, 8),
    )).orderBy(operationalAlertDeliveries.nextAttemptAt).limit(1).for("update", { skipLocked: true });
    if (!delivery) return null;
    const [claimed] = await tx.update(operationalAlertDeliveries).set({ status: "sending", attemptCount: delivery.attemptCount + 1, leaseUntil: new Date(now.getTime() + 60_000), updatedAt: now }).where(eq(operationalAlertDeliveries.id, delivery.id)).returning();
    return claimed ?? null;
  });
}

export async function finishOperationalAlertDelivery(context: Context, input: { deliveryId: string; success: boolean }) {
  const now = context.now?.() ?? new Date();
  return await withDispatcherTransaction(context.db, async (tx) => {
    const [current] = await tx.select({ attempts: operationalAlertDeliveries.attemptCount }).from(operationalAlertDeliveries).where(eq(operationalAlertDeliveries.id, input.deliveryId)).limit(1).for("update");
    if (!current) return false;
    const delayMinutes = Math.min(360, 2 ** Math.min(current.attempts, 8));
    await tx.update(operationalAlertDeliveries).set({
      status: input.success ? "sent" : "failed",
      ...(input.success ? { sentAt: now, lastError: null, leaseUntil: null } : { lastError: "Internal email delivery failed; retry scheduled.", nextAttemptAt: new Date(now.getTime() + delayMinutes * 60_000), leaseUntil: null }),
      updatedAt: now,
    }).where(eq(operationalAlertDeliveries.id, input.deliveryId));
    return true;
  });
}

export async function recordOperationalIncident(context: Context, input: OperationalIncidentInput) {
  return await withDispatcherTransaction(context.db, async (tx) => await recordOperationalIncidentInTransaction(tx, input, context.now?.() ?? new Date()));
}

const WORKER_STARTUP_GRACE_MS = 120_000;
const WORKER_HEARTBEAT_RETENTION_DAYS = 30;
const workerIncidentCategories = ["worker_offline", "worker_degraded"] as const;

async function resolveWorkerIncidents(tx: DatabaseTransaction, service: string, instanceIds: string[], now: Date, categories: readonly (typeof workerIncidentCategories)[number][] = workerIncidentCategories) {
  if (instanceIds.length === 0) return;
  const keys = instanceIds.flatMap((id) => categories.map((category) => fingerprint({ service, provider: "worker", category, fingerprintKey: id })));
  await tx.update(operationalIncidents).set({ status: "resolved", resolvedAt: now, resolvedByUserId: null, updatedAt: now })
    .where(and(inArray(operationalIncidents.fingerprint, keys), inArray(operationalIncidents.status, ["open", "acknowledged"])));
}

export async function writeWorkerHeartbeat(context: Context, input: WorkerHeartbeatInput) {
  const now = context.now?.() ?? new Date();
  const staleAfterSeconds = clampThreshold(input.staleAfterSeconds ?? 90, 90, 15, 3600);
  const staleCutoff = new Date(now.getTime() - staleAfterSeconds * 1000);
  const healthy = input.ready && input.redisReady && input.databaseReady && input.storageReady;
  return await withDispatcherTransaction(context.db, async (tx) => {
    // Serialize writes and lifecycle decisions across replicas without locking unrelated jobs.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`worker-heartbeats:${input.service}`}, 0))`);
    const [written] = await tx.insert(workerHeartbeats).values({
      workerInstanceId: input.workerInstanceId, role: input.role, service: input.service, startedAt: input.startedAt,
      heartbeatAt: now, deploymentId: input.deploymentId ?? null, replicaId: input.replicaId ?? null,
      ready: input.ready, redisReady: input.redisReady, databaseReady: input.databaseReady,
      storageReady: input.storageReady, activeJobs: Math.max(0, Math.trunc(input.activeJobs)),
      lastJobStartedAt: input.lastJobStartedAt, lastJobCompletedAt: input.lastJobCompletedAt, createdAt: now, updatedAt: now,
    }).onConflictDoUpdate({ target: workerHeartbeats.workerInstanceId,
      setWhere: sql`${workerHeartbeats.stoppedAt} is null and ${workerHeartbeats.retiredAt} is null and ${workerHeartbeats.heartbeatAt} < ${now}`,
      set: {
        heartbeatAt: now, ready: input.ready, redisReady: input.redisReady, databaseReady: input.databaseReady,
        storageReady: input.storageReady, activeJobs: Math.max(0, Math.trunc(input.activeJobs)),
        ...(input.lastJobStartedAt ? { lastJobStartedAt: input.lastJobStartedAt } : {}),
        ...(input.lastJobCompletedAt ? { lastJobCompletedAt: input.lastJobCompletedAt } : {}), updatedAt: now,
      },
    }).returning({ workerInstanceId: workerHeartbeats.workerInstanceId });
    if (!written) return null;

    // Railway replica IDs identify a replica within a deployment. A new
    // deployment alone gives no evidence about the fate of any older replica.
    if (healthy && input.deploymentId && input.replicaId) {
      const retired = await tx.update(workerHeartbeats).set({ retiredAt: now, ready: false, activeJobs: 0, updatedAt: now })
        .where(and(eq(workerHeartbeats.service, input.service), eq(workerHeartbeats.deploymentId, input.deploymentId),
          eq(workerHeartbeats.replicaId, input.replicaId), ne(workerHeartbeats.workerInstanceId, input.workerInstanceId),
          lt(workerHeartbeats.startedAt, input.startedAt), lt(workerHeartbeats.heartbeatAt, staleCutoff),
          isNull(workerHeartbeats.stoppedAt), isNull(workerHeartbeats.retiredAt)))
        .returning({ id: workerHeartbeats.workerInstanceId });
      await resolveWorkerIncidents(tx, input.service, retired.map(({ id }) => id), now);
    }

    const pruned = await tx.delete(workerHeartbeats).where(and(eq(workerHeartbeats.service, input.service),
      sql`coalesce(${workerHeartbeats.retiredAt}, ${workerHeartbeats.stoppedAt}, ${workerHeartbeats.heartbeatAt}) < now() - make_interval(days => ${WORKER_HEARTBEAT_RETENTION_DAYS})`))
      .returning({ id: workerHeartbeats.workerInstanceId });
    await resolveWorkerIncidents(tx, input.service, pruned.map(({ id }) => id), now);

    const stale = await tx.select({ id: workerHeartbeats.workerInstanceId }).from(workerHeartbeats)
      .where(and(eq(workerHeartbeats.service, input.service), isNull(workerHeartbeats.stoppedAt),
        isNull(workerHeartbeats.retiredAt), lt(workerHeartbeats.heartbeatAt, staleCutoff)));
    for (const { id } of stale) {
      await recordOperationalIncidentInTransaction(tx, { service: input.service, provider: "worker", severity: "critical", category: "worker_offline", description: "Worker heartbeat expired.", correlationId: id, fingerprintKey: id }, now);
    }
    await resolveWorkerIncidents(tx, input.service, [input.workerInstanceId], now, ["worker_offline"]);
    if (healthy) {
      await resolveWorkerIncidents(tx, input.service, [input.workerInstanceId], now, ["worker_degraded"]);
    } else if (now.getTime() - input.startedAt.getTime() >= WORKER_STARTUP_GRACE_MS) {
      await recordOperationalIncidentInTransaction(tx, { service: input.service, provider: "worker", severity: "error", category: "worker_degraded", description: "Worker readiness check reports one or more required dependencies unavailable.", correlationId: input.workerInstanceId, fingerprintKey: input.workerInstanceId }, now);
    }
    return { workerInstanceId: input.workerInstanceId, heartbeatAt: now };
  });
}

export async function stopWorkerHeartbeat(context: Context, workerInstanceId: string, service = "lobbystack-worker") {
  const now = context.now?.() ?? new Date();
  return await withDispatcherTransaction(context.db, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`worker-heartbeats:${service}`}, 0))`);
    await tx.update(workerHeartbeats).set({ stoppedAt: now, ready: false, activeJobs: 0, updatedAt: now })
      .where(and(eq(workerHeartbeats.workerInstanceId, workerInstanceId), eq(workerHeartbeats.service, service), isNull(workerHeartbeats.stoppedAt)));
    await resolveWorkerIncidents(tx, service, [workerInstanceId], now);
  });
}

export async function listManagedWorkerHealth(context: Context, input: { actorUserId: string; staleAfterSeconds?: number }) {
  const staleAfterSeconds = clampThreshold(input.staleAfterSeconds ?? 90, 90, 15, 3600);
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const { rows } = await tx.execute(sql`select * from app.superadmin_worker_health(${staleAfterSeconds})`);
    const historicalWorkers = rows.filter((row) => row.health_status === "stopped" || row.health_status === "retired");
    const workers = rows.filter((row) => row.health_status !== "stopped" && row.health_status !== "retired");
    const count = (status: string) => workers.filter((row) => row.health_status === status).length;
    const healthy = count("healthy");
    const degraded = count("degraded");
    const offline = count("offline");
    const starting = count("starting");
    const serviceStatus = rows.length === 0 ? "unknown" : healthy > 0
      ? (degraded || offline ? "degraded" : "healthy")
      : degraded || starting ? (degraded ? "degraded" : "starting") : "offline";
    return { staleAfterSeconds, workers, historicalWorkers, serviceStatus, summary: {
      healthy, degraded, offline, starting, unknown: rows.length === 0,
    } };
  });
}

export async function listManagedOperationalIncidents(context: Context, input: {
  actorUserId: string; businessId?: string; severity?: string; provider?: string;
  status?: "open" | "acknowledged" | "resolved"; from?: Date; to?: Date; limit?: number; offset?: number;
}) {
  const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 50)));
  const offset = Math.max(0, Math.trunc(input.offset ?? 0));
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const rows = await tx.select().from(operationalIncidents).where(and(
      input.businessId ? eq(operationalIncidents.businessId, input.businessId) : undefined,
      input.severity ? eq(operationalIncidents.severity, input.severity) : undefined,
      input.provider ? eq(operationalIncidents.provider, input.provider) : undefined,
      input.status ? eq(operationalIncidents.status, input.status) : undefined,
      input.from ? gte(operationalIncidents.lastSeenAt, input.from) : undefined,
      input.to ? lt(operationalIncidents.lastSeenAt, input.to) : undefined,
    )).orderBy(desc(operationalIncidents.lastSeenAt)).limit(limit).offset(offset);
    const activeCount = await tx.select({ id: operationalIncidents.id }).from(operationalIncidents).where(inArray(operationalIncidents.status, ["open", "acknowledged"]));
    return { data: rows, activeCount: activeCount.length, limit, offset };
  });
}

export async function listManagedOperationalAlertDeliveries(context: Context, input: { actorUserId: string; limit?: number }) {
  const limit = Math.min(100, Math.max(1, Math.trunc(input.limit ?? 30)));
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await tx.select({ id: operationalAlertDeliveries.id, incidentId: operationalAlertDeliveries.incidentId, businessId: operationalAlertDeliveries.businessId, eventType: operationalAlertDeliveries.eventType, status: operationalAlertDeliveries.status, attemptCount: operationalAlertDeliveries.attemptCount, sentAt: operationalAlertDeliveries.sentAt, lastError: operationalAlertDeliveries.lastError, createdAt: operationalAlertDeliveries.createdAt, updatedAt: operationalAlertDeliveries.updatedAt }).from(operationalAlertDeliveries).orderBy(desc(operationalAlertDeliveries.createdAt)).limit(limit);
  });
}

async function changeIncident(context: Context, input: { actorUserId: string; incidentId: string; requestId: string; status: "acknowledged" | "resolved" }) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [row] = await tx.select({ id: operationalIncidents.id, status: operationalIncidents.status, service: operationalIncidents.service, category: operationalIncidents.category }).from(operationalIncidents).where(eq(operationalIncidents.id, input.incidentId)).limit(1).for("update");
    if (!row) throw Object.assign(new Error("Operational incident not found."), { status: 404, code: "not_found" });
    if (row.status === "resolved") return row;
    const now = context.now?.() ?? new Date();
    await tx.update(operationalIncidents).set({ status: input.status, ...(input.status === "acknowledged" ? { acknowledgedAt: now, acknowledgedByUserId: input.actorUserId } : { resolvedAt: now, resolvedByUserId: input.actorUserId }), updatedAt: now }).where(eq(operationalIncidents.id, input.incidentId));
    await tx.insert(platformAdminAuditEvents).values({ actorUserId: input.actorUserId, action: `operational_incident.${input.status}`, targetType: "operational_incident", targetId: input.incidentId, requestId: input.requestId, changes: { previousStatus: row.status, status: input.status, service: row.service, category: row.category }, createdAt: now });
    return { ...row, status: input.status };
  });
}

export async function acknowledgeManagedOperationalIncident(context: Context, input: { actorUserId: string; incidentId: string; requestId: string }) {
  return await changeIncident(context, { ...input, status: "acknowledged" });
}
export async function resolveManagedOperationalIncident(context: Context, input: { actorUserId: string; incidentId: string; requestId: string }) {
  return await changeIncident(context, { ...input, status: "resolved" });
}
