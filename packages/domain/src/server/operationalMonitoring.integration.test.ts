import { createHash, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { billingUsageEvents, businesses, calls, commercialCustomers, commercialPayments, createDatabaseClient, operationalAlertDeliveries, operationalIncidents, outboxMessages, stripeWebhookEvents, tenantOperationalLimits, users, workerHeartbeats, withDispatcherTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { calendarRequiresReauthorization, claimOperationalAlertDelivery, finishOperationalAlertDelivery, pruneOperationalHistory, queueOperationalAlertNotifications, recordOperationalIncidentInTransaction, resolveOperationalIncident, scanOperationalAlertTriggers, stopWorkerHeartbeat, listManagedWorkerHealth, writeWorkerHeartbeat } from "./operationalMonitoring";
import { startLivePhoneCall } from "./liveCalls";
import { DEFAULT_CLIENT_LIMITS } from "./superadmin-managed-clients";
import { periodKeyFor } from "./usage";
import { hasOpenVoiceLimitRequest, requestVoiceLimitIncrease } from "./voiceLimit";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Operational monitoring integration tests require an isolated local test database.");
}
const client = testUrl ? createDatabaseClient("lobbystack_dispatcher", { DATABASE_URL: testUrl }) : undefined;
const fixtureClient = testUrl ? createDatabaseClient("lobbystack_migrator", { ...process.env, DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); await fixtureClient?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback integration fixture");
  try { await client!.db.transaction(async (tx) => { await run(tx); throw rollback; }); }
  catch (error) { if (error !== rollback) throw error; }
}

describe.skipIf(!testUrl)("persistent operations monitoring", () => {
  it("keeps an expired calendar access token connected when refresh credentials remain", () => {
    const now = new Date("2026-11-01T12:00:00.000Z");
    expect(calendarRequiresReauthorization({ status: "connected", expiresAt: new Date(now.getTime() - 60_000), hasRefreshToken: true }, now)).toBe(false);
    expect(calendarRequiresReauthorization({ status: "connected", expiresAt: new Date(now.getTime() - 60_000), hasRefreshToken: false }, now)).toBe(true);
    expect(calendarRequiresReauthorization({ status: "disconnected", expiresAt: null, hasRefreshToken: true }, now)).toBe(true);
  });

  it("uses restricted worker and dispatcher roles and detects Stripe webhook failures", async () => {
    const worker = createDatabaseClient("lobbystack_worker");
    const dispatcher = createDatabaseClient("lobbystack_dispatcher");
    const id = randomUUID();
    const businessId = randomUUID();
    const customerId = randomUUID();
    const now = new Date("2026-11-10T12:00:00.000Z");
    try {
      const role = await dispatcher.pool.query<{ current_user: string; worker_bypass: boolean; dispatcher_bypass: boolean; worker_update: boolean; dispatcher_update: boolean; force_rls: boolean }>(`select current_user, (select rolbypassrls from pg_roles where rolname='lobbystack_worker') worker_bypass, (select rolbypassrls from pg_roles where rolname='lobbystack_dispatcher') dispatcher_bypass, has_table_privilege('lobbystack_worker','public.operational_incidents','UPDATE') worker_update, has_table_privilege('lobbystack_dispatcher','public.operational_incidents','UPDATE') dispatcher_update, (select relforcerowsecurity from pg_class where oid='public.operational_incidents'::regclass) force_rls`);
      expect(role.rows[0]).toMatchObject({ current_user: "lobbystack_dispatcher", worker_bypass: false, dispatcher_bypass: false, worker_update: false, dispatcher_update: true, force_rls: true });
      await fixtureClient!.db.insert(stripeWebhookEvents).values({ stripeEventId: `evt_${id}`, eventType: "invoice.payment_failed", status: "failed", payload: {}, lastError: "provider failure", createdAt: new Date(now.getTime() - 20 * 60_000), updatedAt: now });
      await fixtureClient!.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Restricted scanner fixture", timezone: "UTC", businessType: "test", status: "active" });
      await fixtureClient!.db.insert(commercialCustomers).values({ id: customerId, name: "Scanner fixture", tenantId: businessId });
      await fixtureClient!.db.insert(commercialPayments).values({ customerId, stripeObjectId: `in_${id}`, kind: "invoice", status: "paid", amountCents: 100_000, occurredAt: now });
      const range = [new Date(now.getTime() - 1), new Date(now.getTime() + 1)] as const;
      const aggregate = sql`select * from app.dispatcher_stripe_revenue(array[${businessId}]::uuid[], ${range[0]}, ${range[1]})`;
      const noContext = await dispatcher.db.execute(aggregate);
      expect(noContext.rows).toEqual([]);
      const withContext = await withDispatcherTransaction(dispatcher.db, async (tx) => tx.execute(aggregate));
      expect(withContext.rows).toEqual([{ business_id: businessId, net_usd_cents: "100000", non_usd: false }]);
      expect((await dispatcher.pool.query("select has_table_privilege(current_user, 'public.commercial_payments', 'SELECT')")).rows[0].has_table_privilege).toBe(false);
      await fixtureClient!.db.insert(calls).values(Array.from({ length: 2 }, (_, i) => ({ businessId, providerCallId: `restricted-${id}-${i}`, transport: "telephone", status: "failed", disposition: "setup_failed", startedAt: new Date(now.getTime() - (i + 1) * 60_000), endedAt: new Date(now.getTime() - i * 30_000) })));
      await scanOperationalAlertTriggers({ worker: { db: worker.db }, dispatcher: { db: dispatcher.db }, now: () => now }, { businessIds: [businessId], thresholds: { repeatedCallFailures: 2 } });
      const incidents = await withDispatcherTransaction(dispatcher.db, async (tx) => tx.select().from(operationalIncidents).where(eq(operationalIncidents.provider, "stripe")));
      expect(incidents.some((incident) => incident.category === "billing_webhook_failures" && incident.description.includes("Stripe billing webhook"))).toBe(true);
      const tenantIncidents = await withDispatcherTransaction(dispatcher.db, async (tx) => tx.select().from(operationalIncidents).where(eq(operationalIncidents.businessId, businessId)));
      expect(tenantIncidents.some((incident) => incident.category === "repeated_call_failures")).toBe(true);
      await expect(withDispatcherTransaction(worker.db, async (tx) => tx.update(operationalIncidents).set({ status: "resolved" }).where(eq(operationalIncidents.id, id)))).rejects.toMatchObject({ cause: { code: "42501" } });
    } finally {
      await fixtureClient!.db.delete(operationalIncidents).where(eq(operationalIncidents.businessId, businessId));
      await fixtureClient!.db.delete(commercialCustomers).where(eq(commercialCustomers.id, customerId));
      await fixtureClient!.db.delete(calls).where(eq(calls.businessId, businessId));
      await fixtureClient!.db.delete(businesses).where(eq(businesses.id, businessId));
      await fixtureClient!.db.delete(stripeWebhookEvents).where(eq(stripeWebhookEvents.stripeEventId, `evt_${id}`));
      const stripeFingerprint = createHash("sha256").update("global:stripe:commercial_billing:billing_webhook_failures:stripe:last_day").digest("hex");
      await fixtureClient!.db.delete(operationalIncidents).where(eq(operationalIncidents.fingerprint, stripeFingerprint));
      await worker.pool.end();
      await dispatcher.pool.end();
    }
  });

  it("raises late and abandoned queue messages and closes both once they are gone", async () => {
    const dispatcher = createDatabaseClient("lobbystack_dispatcher");
    const worker = createDatabaseClient("lobbystack_worker");
    const admin = fixtureClient!.db;
    const [late, dead] = [randomUUID(), randomUUID()];
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const scan = () => scanOperationalAlertTriggers({ worker: { db: worker.db }, dispatcher: { db: dispatcher.db } }, { businessIds: [] });
    const status = async () => Object.fromEntries((await admin.select().from(operationalIncidents).where(and(eq(operationalIncidents.service, "outbox"), sql`${operationalIncidents.status} <> 'resolved'`))).map((row) => [row.category, row.description]));
    const others = await admin.select({ id: outboxMessages.id }).from(outboxMessages).where(sql`${outboxMessages.publishedAt} is null`);
    try {
      if (others.length) await admin.update(outboxMessages).set({ publishedAt: new Date() }).where(sql`${outboxMessages.publishedAt} is null`);
      await admin.insert(outboxMessages).values([
        { id: late, topic: "email.send", aggregateType: "test", dedupeKey: late, payload: {}, availableAt: hourAgo },
        { id: dead, topic: "sms.send", aggregateType: "test", dedupeKey: dead, payload: {}, availableAt: hourAgo, attempts: 10, deadLetteredAt: new Date() },
      ]);
      await scan();
      expect(await status()).toEqual({ outbox_delayed: expect.stringContaining("1 queued message(s) are more than 5 minutes late"), outbox_dead_lettered: expect.stringContaining("not delivered: sms.send") });
      await admin.delete(outboxMessages).where(sql`${outboxMessages.id} in (${late}, ${dead})`);
      await scan();
      expect(await status()).toEqual({});
    } finally {
      await admin.delete(outboxMessages).where(sql`${outboxMessages.id} in (${late}, ${dead})`);
      await admin.delete(operationalIncidents).where(eq(operationalIncidents.service, "outbox"));
      await dispatcher.pool.end(); await worker.pool.end();
    }
  });

  it("clears old operational history but keeps what still prevents a duplicate or is unresolved", async () => {
    const dispatcher = createDatabaseClient("lobbystack_dispatcher");
    const admin = fixtureClient!.db;
    const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000);
    const message = (topic: string, publishedAt: Date | null) => ({ id: randomUUID(), topic, aggregateType: "test", dedupeKey: randomUUID(), payload: {}, publishedAt });
    const messages = { oldRefresh: message("realtime.publish", ago(8)), newRefresh: message("realtime.publish", ago(6)), pending: message("snapshot.refresh", null), oldEmail: message("email.send", ago(400)) };
    const incident = (status: string, resolvedAt: Date | null) => ({ id: randomUUID(), service: "retention-test", severity: "warning", category: "test", description: "test", fingerprint: randomUUID(), firstSeenAt: ago(500), lastSeenAt: ago(500), occurrenceCount: 1, status, resolvedAt });
    const incidents = { old: incident("resolved", ago(366)), recent: incident("resolved", ago(300)), open: incident("open", null) };
    const delivery = { id: randomUUID(), incidentId: incidents.old.id, eventType: "opened", dedupeKey: randomUUID(), recipient: "ops@example.invalid", subject: "s", body: "b", status: "sent", attemptCount: 1, nextAttemptAt: ago(400), createdAt: ago(400) };
    try {
      await admin.insert(outboxMessages).values(Object.values(messages));
      await admin.insert(operationalIncidents).values(Object.values(incidents));
      await admin.insert(operationalAlertDeliveries).values(delivery);
      await pruneOperationalHistory({ db: dispatcher.db });
      const keptMessages = (await admin.select({ id: outboxMessages.id }).from(outboxMessages)).map((row) => row.id);
      expect(Object.entries(messages).filter(([, row]) => keptMessages.includes(row.id)).map(([name]) => name)).toEqual(["newRefresh", "pending", "oldEmail"]);
      const keptIncidents = (await admin.select({ id: operationalIncidents.id }).from(operationalIncidents).where(eq(operationalIncidents.service, "retention-test"))).map((row) => row.id);
      expect(keptIncidents.sort()).toEqual([incidents.recent.id, incidents.open.id].sort());
    } finally {
      for (const row of Object.values(messages)) await admin.delete(outboxMessages).where(eq(outboxMessages.id, row.id));
      await admin.delete(operationalIncidents).where(eq(operationalIncidents.service, "retention-test"));
      await dispatcher.pool.end();
    }
  });

  it("keeps one open limit request per client and closes it once the limit is raised", async () => {
    const worker = createDatabaseClient("lobbystack_worker");
    const dispatcher = createDatabaseClient("lobbystack_dispatcher");
    const admin = fixtureClient!.db;
    const operatorId = randomUUID(); const id = randomUUID(); const other = randomUUID();
    const context = { dispatcher: dispatcher.db };
    const scan = () => scanOperationalAlertTriggers({ worker: { db: worker.db }, dispatcher: { db: dispatcher.db } }, { businessIds: [id] });
    try {
      await admin.insert(users).values({ id: operatorId, email: `${operatorId}@example.invalid`, normalizedEmail: `${operatorId}@example.invalid` });
      for (const businessId of [id, other]) {
        await admin.insert(businesses).values({ id: businessId, slug: businessId, name: "Limit request fixture", timezone: "UTC", businessType: "test", status: "active" });
        await admin.insert(tenantOperationalLimits).values({ businessId, limitBehavior: "block_new_calls", unlimitedVoiceMinutes: true, voiceCallCountLimit: 1, updatedByUserId: operatorId });
        await admin.insert(calls).values({ businessId, providerCallId: randomUUID(), transport: "telephone", status: "completed", startedAt: new Date(), endedAt: new Date() });
      }
      await requestVoiceLimitIncrease(context, { businessId: id });
      await requestVoiceLimitIncrease(context, { businessId: id });
      const requests = await admin.select().from(operationalIncidents).where(eq(operationalIncidents.businessId, id));
      expect(requests).toMatchObject([{ category: "call_limit_increase_requested", occurrenceCount: 2, status: "open" }]);
      expect(await hasOpenVoiceLimitRequest(context, { businessId: other })).toBe(false);

      await scan();
      expect(await hasOpenVoiceLimitRequest(context, { businessId: id })).toBe(true);
      await admin.update(tenantOperationalLimits).set({ voiceCallCountLimit: 100 }).where(eq(tenantOperationalLimits.businessId, id));
      await scan();
      expect(await hasOpenVoiceLimitRequest(context, { businessId: id })).toBe(false);
    } finally {
      for (const businessId of [id, other]) {
        await admin.delete(operationalIncidents).where(eq(operationalIncidents.businessId, businessId));
        await admin.delete(businesses).where(eq(businesses.id, businessId));
      }
      await admin.delete(users).where(eq(users.id, operatorId));
      await Promise.all([worker.pool.end(), dispatcher.pool.end()]);
    }
  });

  it("answers a fourth call at once, and a call past the minutes, on the default limits and warns the operator", async () => {
    const worker = createDatabaseClient("lobbystack_worker");
    const dispatcher = createDatabaseClient("lobbystack_dispatcher");
    const admin = fixtureClient!.db;
    const businessId = randomUUID();
    await admin.insert(businesses).values({ id: businessId, slug: businessId, name: "Default limits fixture", timezone: "UTC", businessType: "test", status: "active" });
    await admin.insert(tenantOperationalLimits).values({ businessId, ...DEFAULT_CLIENT_LIMITS });
    const scan = async () => {
      await scanOperationalAlertTriggers({ worker: { db: worker.db }, dispatcher: { db: dispatcher.db } }, { businessIds: [businessId] });
      const rows = await admin.select().from(operationalIncidents).where(eq(operationalIncidents.businessId, businessId));
      return rows.filter((row) => row.status === "open").map((row) => row.category);
    };
    const start = () => startLivePhoneCall({ db: worker.db }, { businessId, sessionId: `rtc_${randomUUID()}`, from: "+14155550170", to: "+14155550199" });
    try {
      for (let index = 0; index < 3; index += 1) await start();
      expect(await scan()).not.toContain("concurrent_calls_exceeded");
      const fourth = await start();
      expect(await admin.select().from(calls).where(eq(calls.id, fourth!.callId))).toMatchObject([{ endedAt: null, disposition: null }]);
      expect(await scan()).toContain("concurrent_calls_exceeded");

      // Calls that follow each other never count as simultaneous.
      await admin.update(calls).set({ startedAt: sql`now() - interval '25 hours'`, endedAt: sql`now() - interval '24 hours 50 minutes'`, status: "completed", providerDurationSeconds: 501 * 60 / 4 }).where(eq(calls.businessId, businessId));
      for (let index = 1; index <= 4; index += 1) await admin.insert(calls).values({ businessId, providerCallId: randomUUID(), transport: "telephone", status: "completed", startedAt: new Date(Date.now() - index * 60_000), endedAt: new Date(Date.now() - (index - 1) * 60_000), providerDurationSeconds: 501 * 60 });
      await admin.insert(billingUsageEvents).values({ businessId, periodKey: periodKeyFor(), sourceKey: randomUUID(), usageKind: "voice_seconds", quantity: 501 * 60, isFinal: true });
      expect((await start())!.callId).toBeTruthy();
      const open = await scan();
      expect(open).not.toContain("concurrent_calls_exceeded");
      expect(open).toContain("usage_limit_exceeded");
    } finally {
      await admin.delete(operationalIncidents).where(eq(operationalIncidents.businessId, businessId));
      await admin.delete(businesses).where(eq(businesses.id, businessId));
      await Promise.all([worker.pool.end(), dispatcher.pool.end()]);
    }
  });

  it("raises and resolves tenant call, usage, and stale-session alerts from observed data", async () => {
    await rollbackTest(async (tx) => {
      const db = tx as unknown as Database;
      const adminId = randomUUID(); const businessId = randomUUID();
      const now = new Date("2026-10-15T12:00:00.000Z");
      await tx.insert(users).values({ id: adminId, email: `${adminId}@example.invalid`, normalizedEmail: `${adminId}@example.invalid`, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
      await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Alert trigger fixture", timezone: "UTC", businessType: "test", status: "active" });
      await tx.insert(tenantOperationalLimits).values({ businessId, voiceMinutesLimit: 5, voiceCallCountLimit: 2, maxConcurrentCalls: 1, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: false, warningThresholdPercent: 80, limitBehavior: "warn_only", updatedByUserId: adminId });
      await tx.insert(calls).values(Array.from({ length: 3 }, (_, index) => ({ businessId, providerCallId: `failed-${randomUUID()}`, transport: "telephone", status: "failed", disposition: "setup_failed", startedAt: new Date(now.getTime() - (index + 1) * 60_000), endedAt: new Date(now.getTime() - index * 30_000) })));
      await tx.insert(calls).values({ businessId, providerCallId: `stale-${randomUUID()}`, transport: "telephone", status: "active", startedAt: new Date(now.getTime() - 60 * 60_000) });
      const result = await scanOperationalAlertTriggers({ worker: { db }, dispatcher: { db }, now: () => now }, { businessIds: [businessId], thresholds: { repeatedCallFailures: 3, staleCallMinutes: 30 } });
      expect(result.examined).toBe(1);
      const active = await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select({ category: operationalIncidents.category }).from(operationalIncidents).where(eq(operationalIncidents.businessId, businessId)));
      expect(active.map((incident) => incident.category)).toEqual(expect.arrayContaining(["repeated_call_failures", "stale_active_calls", "usage_limit_exceeded"]));
      await scanOperationalAlertTriggers({ worker: { db }, dispatcher: { db }, now: () => new Date(now.getTime() + 60 * 60_000) }, { businessIds: [businessId], thresholds: { repeatedCallFailures: 3, staleCallMinutes: 30 } });
      const recovered = await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select({ category: operationalIncidents.category, status: operationalIncidents.status }).from(operationalIncidents).where(eq(operationalIncidents.businessId, businessId)));
      expect(recovered.find((incident) => incident.category === "repeated_call_failures")?.status).toBe("resolved");
      // A new month closes last month's usage warnings.
      const usageAlerts = async () => (await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select({ status: operationalIncidents.status }).from(operationalIncidents).where(and(eq(operationalIncidents.businessId, businessId), eq(operationalIncidents.category, "usage_limit_exceeded"))))).map((incident) => incident.status);
      expect(await usageAlerts()).toEqual(["open"]);
      const nextMonth = new Date("2026-11-02T12:00:00.000Z");
      await scanOperationalAlertTriggers({ worker: { db }, dispatcher: { db, now: () => nextMonth }, now: () => nextMonth }, { businessIds: [businessId] });
      expect(await usageAlerts()).toEqual(["resolved"]);
    });
  });

  it("deduplicates incidents, sanitizes descriptions and detects stale worker heartbeats", async () => {
    await rollbackTest(async (tx) => {
      const db = tx as unknown as Database;
      const event = { service: "test-worker", provider: "queue", severity: "error" as const, category: "job_failed", description: "secret-like details\nwith controls", correlationId: randomUUID() };
      const incidentId = await withDispatcherTransaction(db, async (dispatcherTx) => await recordOperationalIncidentInTransaction(dispatcherTx, event));
      const sameIncidentId = await withDispatcherTransaction(db, async (dispatcherTx) => await recordOperationalIncidentInTransaction(dispatcherTx, event));
      expect(sameIncidentId).toBe(incidentId);
      const [incident] = await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select().from(operationalIncidents).where(eq(operationalIncidents.id, incidentId!)));
      expect(incident?.occurrenceCount).toBe(2);
      expect(incident?.description).toBe("secret-like details with controls");

      const start = new Date();
      const staleWorkerId = randomUUID();
      const freshWorkerId = randomUUID();
      const heartbeat = (workerInstanceId: string, now: Date) => writeWorkerHeartbeat({ db, now: () => now }, {
        workerInstanceId, role: "consumer", service: "test-worker", startedAt: start, ready: true,
        redisReady: true, databaseReady: true, storageReady: true, activeJobs: 0,
        lastJobStartedAt: null, lastJobCompletedAt: null, staleAfterSeconds: 15,
      });
      await heartbeat(staleWorkerId, start);
      await heartbeat(freshWorkerId, new Date(start.getTime() + 20_000));
      const stale = await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select().from(operationalIncidents).where(and(eq(operationalIncidents.category, "worker_offline"), eq(operationalIncidents.correlationId, staleWorkerId))));
      expect(stale).toHaveLength(1);
      const fresh = await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select().from(workerHeartbeats).where(eq(workerHeartbeats.workerInstanceId, freshWorkerId)));
      expect(fresh[0]?.ready).toBe(true);
    });
  });

  it("excludes stopped workers, replaces only the matching stale replica, and keeps other outages visible", async () => {
    const dispatcher = createDatabaseClient("lobbystack_dispatcher");
    const app = createDatabaseClient("lobbystack_app");
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const [replaced, missing, stopped, replacement, overlapping] = ids as [string, string, string, string, string];
    const adminId = randomUUID();
    const deploymentId = randomUUID();
    const service = `worker-test-${adminId}`;
    const now = new Date();
    const contextAt = (at: Date) => ({ db: dispatcher.db, now: () => at });
    const past = new Date(now.getTime() - 120_000);
    const beat = (id: string, at: Date, slot: string, deployment = deploymentId) => writeWorkerHeartbeat(contextAt(at), {
      workerInstanceId: id, role: "consumer", service, startedAt: at,
      deploymentId: deployment, replicaId: slot,
      ready: true, redisReady: true, databaseReady: true, storageReady: true,
      activeJobs: 0, lastJobCompletedAt: null, lastJobStartedAt: null,
    });
    try {
      await fixtureClient!.db.insert(users).values({ id: adminId, email: `${adminId}@example.invalid`, normalizedEmail: `${adminId}@example.invalid`,
        platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
      await beat(replaced, past, "a");
      await beat(missing, past, "b");
      await beat(stopped, past, "c");
      await stopWorkerHeartbeat(contextAt(past), stopped, service);
      await beat(overlapping, now, "a", randomUUID());
      const overlappingState = await listManagedWorkerHealth({ db: app.db }, { actorUserId: adminId });
      expect(overlappingState.workers.find((row) => row.worker_instance_id === replaced)?.health_status).toBe("offline");
      await beat(replacement, now, "a");
      const health = await listManagedWorkerHealth({ db: app.db }, { actorUserId: adminId });
      expect(health.historicalWorkers.find((row) => row.worker_instance_id === replaced)?.health_status).toBe("retired");
      expect(health.historicalWorkers.find((row) => row.worker_instance_id === stopped)?.health_status).toBe("stopped");
      expect(health.workers.find((row) => row.worker_instance_id === missing)?.health_status).toBe("offline");
      expect(health.workers.find((row) => row.worker_instance_id === replacement)?.health_status).toBe("healthy");
      expect(health.workers.find((row) => row.worker_instance_id === overlapping)?.health_status).toBe("healthy");
      expect(await beat(stopped, new Date(now.getTime() + 1000), "c")).toBeNull();
      const incidents = await withDispatcherTransaction(dispatcher.db, async (tx) => tx.select().from(operationalIncidents).where(eq(operationalIncidents.service, service)));
      expect(incidents.find((row) => row.correlationId === replaced)?.status).toBe("resolved");
      expect(incidents.find((row) => row.correlationId === missing)?.status).toBe("open");
      expect(incidents.find((row) => row.correlationId === stopped)).toBeUndefined();
    } finally {
      await fixtureClient!.db.delete(operationalIncidents).where(eq(operationalIncidents.service, service));
      await fixtureClient!.db.delete(workerHeartbeats).where(eq(workerHeartbeats.service, service));
      await fixtureClient!.db.delete(users).where(eq(users.id, adminId));
      await app.pool.end();
      await dispatcher.pool.end();
    }
  });

  it("queues tenant and recovery emails with cooldown, retries, deduplication and persistent delivery status", async () => {
    await rollbackTest(async (tx) => {
      let now = new Date("2026-10-01T12:00:00.000Z");
      const db = tx as unknown as Database;
      const context = { db, now: () => now };
      const incidentId = await withDispatcherTransaction(db, async (dispatcherTx) => await recordOperationalIncidentInTransaction(dispatcherTx, {
        service: "calendar-sync", provider: "google_calendar", severity: "error", category: "calendar_sync_failed", description: "Calendar sync failed\naccess_token=supersecret",
      }, now));
      const first = await queueOperationalAlertNotifications(context, { recipient: "ops@example.invalid", adminBaseUrl: "https://admin.example.invalid", cooldownMinutes: 30 });
      expect(first.queued).toBe(1);
      expect((await queueOperationalAlertNotifications(context, { recipient: "ops@example.invalid", adminBaseUrl: "https://admin.example.invalid", cooldownMinutes: 30 })).queued).toBe(0);
      const claimed = await claimOperationalAlertDelivery(context);
      expect(claimed).toMatchObject({ incidentId, eventType: "opened", status: "sending", attemptCount: 1 });
      expect(claimed?.body).toContain(`/internal?incident=${incidentId}`);
      expect(claimed?.body).not.toContain("supersecret");
      await finishOperationalAlertDelivery(context, { deliveryId: claimed!.id, success: false });
      now = new Date(now.getTime() + 60_000);
      expect(await claimOperationalAlertDelivery(context)).toBeNull();
      now = new Date(now.getTime() + 120_000);
      const retry = await claimOperationalAlertDelivery(context);
      expect(retry).toMatchObject({ id: claimed!.id, status: "sending", attemptCount: 2 });
      await finishOperationalAlertDelivery(context, { deliveryId: retry!.id, success: true });
      const queue = async (limit = 50) => (await queueOperationalAlertNotifications(context, { recipient: "ops@example.invalid", adminBaseUrl: "https://admin.example.invalid", cooldownMinutes: 30, limit })).queued;
      now = new Date(now.getTime() + 31 * 60_000);
      expect(await queue()).toBe(0);
      now = new Date(now.getTime() + 24 * 60 * 60_000);
      // With room for one email, a new critical problem goes before the reminder.
      const criticalId = await recordOperationalIncidentInTransaction(tx, { service: "voice", severity: "critical", category: "voice_down", description: "Voice is down." }, now);
      expect(await queue(1)).toBe(1);
      const urgent = await claimOperationalAlertDelivery(context);
      expect(urgent?.incidentId).toBe(criticalId);
      await finishOperationalAlertDelivery(context, { deliveryId: urgent!.id, success: true });
      expect(await queue()).toBe(1);
      const reminder = await claimOperationalAlertDelivery(context);
      expect(reminder?.eventType).toBe("opened");
      await finishOperationalAlertDelivery(context, { deliveryId: reminder!.id, success: true });
      await resolveOperationalIncident(context, { service: "calendar-sync", provider: "google_calendar", category: "calendar_sync_failed" });
      now = new Date(now.getTime() + 1_000);
      expect((await queueOperationalAlertNotifications(context, { recipient: "ops@example.invalid", adminBaseUrl: "https://admin.example.invalid", cooldownMinutes: 30 })).queued).toBe(1);
      const recovery = await claimOperationalAlertDelivery(context);
      expect(recovery?.eventType).toBe("recovery");
      await finishOperationalAlertDelivery(context, { deliveryId: recovery!.id, success: true });
      const deliveries = await withDispatcherTransaction(db, async (dispatcherTx) => await dispatcherTx.select().from(operationalAlertDeliveries));
      expect(deliveries.filter((delivery) => delivery.incidentId === incidentId)).toHaveLength(3);
      expect(deliveries.filter((delivery) => delivery.incidentId === incidentId).map((delivery) => delivery.status)).toEqual(["sent", "sent", "sent"]);
    });
  });
});
