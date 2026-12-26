import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { billingUsageEvents, businesses, calls, createDatabaseClient, lmcSettings, outboxMessages, phoneNumbers, platformAdminAuditEvents, tenantOperationalLimits, widgetKeys, users, withBusinessTransaction, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { assignManagedPhoneNumber, moveManagedPhoneNumber, unassignManagedPhoneNumber } from "./superadmin-phones";
import { correctUsageInTransaction, reserveUsageInTransaction } from "./usage";
import { findAvailability, rescheduleAppointmentInTransaction } from "./booking";
import { prepareLiveCallTransfer, recordLiveCallTransferResult } from "./liveCalls";
import { readManagedTenantCapabilities, updateManagedOperationalLimits, updateManagedTenantCapabilities } from "./superadmin-managed-clients";
import { receiveInboundSms } from "./sms";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Superadmin phone integration tests require an isolated local test database.");
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback integration fixture");
  try { await client!.db.transaction(async (tx) => { await run(tx); throw rollback; }); }
  catch (error) { if (error !== rollback) throw error; }
}

describe.skipIf(!testUrl)("superadmin phone assignment against isolated PostgreSQL", () => {
  it("claims and accounts for one SIP transfer across concurrent restricted workers", async () => {
    const businessId = randomUUID();
    const callId = randomUUID();
    const sessionId = `live-${callId}`;
    const call = { businessId, callId, sessionId };
    try {
      await client!.db.insert(businesses).values({ id: businessId, slug: businessId, name: "SIP claim fixture", timezone: "UTC", businessType: "test", status: "active" });
      await client!.db.insert(calls).values({ id: callId, businessId, provider: "openai_live", providerCallId: sessionId, transport: "voice", startedAt: new Date() });
      const attempt = () => client!.db.transaction(async (tx) => {
        await tx.execute(sql`set local role lobbystack_worker`);
        return prepareLiveCallTransfer({ db: tx as unknown as Database }, call);
      });
      expect((await Promise.all([attempt(), attempt()])).sort()).toEqual(["already_requested", "preparing"]);
      await client!.db.transaction(async (tx) => {
        await tx.execute(sql`set local role lobbystack_worker`);
        await recordLiveCallTransferResult({ db: tx as unknown as Database }, { ...call, result: "submitted" });
        await recordLiveCallTransferResult({ db: tx as unknown as Database }, { ...call, result: "outcome_unknown" });
      });
      const [stored] = await client!.db.select().from(calls).where(eq(calls.id, callId));
      expect(stored).toMatchObject({ transferState: "outcome_unknown", status: "started" });
      const usage = await client!.db.select({ quantity: billingUsageEvents.quantity }).from(billingUsageEvents).where(eq(billingUsageEvents.sourceKey, `outbound_call:${callId}`));
      expect(usage).toEqual([{ quantity: 1 }]);
      await expect(attempt()).resolves.toBe("already_requested");
    } finally {
      await client!.db.delete(businesses).where(eq(businesses.id, businessId));
    }
  });

  it("serializes concurrent new-call admission at the tenant concurrency limit", async () => {
    const adminId = randomUUID(); const businessId = randomUUID();
    const callIds = [randomUUID(), randomUUID()];
    const startedAt = new Date();
    try {
      await client!.db.transaction(async (tx) => {
        await tx.insert(users).values({ id: adminId, email: `${adminId}@example.invalid`, normalizedEmail: `${adminId}@example.invalid`, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
        await tx.insert(businesses).values({ id: businessId, slug: businessId, name: "Concurrent admission fixture", timezone: "UTC", businessType: "test", status: "active", lmcVoiceEnabled: true });
        await tx.insert(tenantOperationalLimits).values({ businessId, voiceMinutesLimit: null, voiceCallCountLimit: null, maxConcurrentCalls: 1, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: true, warningThresholdPercent: 80, limitBehavior: "block_new_calls", updatedByUserId: adminId });
      });
      const admit = (callId: string) => withBusinessTransaction(client!.db, { businessId, actorType: "worker" }, async (tx) => {
        await tx.insert(calls).values({ id: callId, businessId, providerCallId: `concurrent-${callId}`, transport: "telephone", startedAt });
        const result = await tx.execute<{ allowed: boolean }>(sql`select app.admit_operational_voice_call(${businessId}::uuid,${callId}::uuid,${startedAt}::timestamptz,true) as allowed`);
        return result.rows[0]?.allowed === true;
      });
      expect([...(await Promise.all(callIds.map(admit)))].sort()).toEqual([false, true]);
    } finally {
      await client!.db.delete(businesses).where(eq(businesses.id, businessId));
      await client!.db.delete(users).where(eq(users.id, adminId));
    }
  });

  it("assigns, replaces, transfers and unassigns numbers safely and keeps inbound SIP resolution tenant-scoped", async () => {
    await rollbackTest(async (tx) => {
      const adminId = randomUUID(); const regularId = randomUUID();
      const firstTenant = randomUUID(); const secondTenant = randomUUID();
      await tx.insert(users).values([
        { id: adminId, email: `${adminId}@example.invalid`, normalizedEmail: `${adminId}@example.invalid`, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true },
        { id: regularId, email: `${regularId}@example.invalid`, normalizedEmail: `${regularId}@example.invalid` },
      ]);
      await tx.insert(businesses).values([
        { id: firstTenant, slug: firstTenant, name: "Phone ops one", timezone: "UTC", businessType: "test", status: "active", lmcVoiceEnabled: true },
        { id: secondTenant, slug: secondTenant, name: "Phone ops two", timezone: "UTC", businessType: "test", status: "active", lmcVoiceEnabled: true },
      ]);
      await tx.insert(lmcSettings).values([
        { tenantId: firstTenant, config: {} as never, captureTokenHash: "a".repeat(64), enabled: true },
        { tenantId: secondTenant, config: {} as never, captureTokenHash: "b".repeat(64), enabled: true },
      ]);
      await tx.insert(tenantOperationalLimits).values({ businessId: firstTenant, voiceMinutesLimit: 2, voiceCallCountLimit: 1, maxConcurrentCalls: null, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: false, warningThresholdPercent: 75, limitBehavior: "block_new_calls", updatedByUserId: adminId });
      const capabilityUpdate = await updateManagedTenantCapabilities({ db: tx as unknown as Database }, { actorUserId: adminId, tenantId: firstTenant, requestId: randomUUID(), capabilities: { appointment_booking: false, appointment_rescheduling: false, outbound_voice: false, website_widget: false, sms: false } });
      expect(capabilityUpdate.tenantId).toBe(firstTenant);
      const defaultCapabilities = await readManagedTenantCapabilities({ db: tx as unknown as Database }, { actorUserId: adminId, tenantId: secondTenant });
      expect(defaultCapabilities.appointment_booking).toEqual({ enabled: true, overridden: false });
      const capabilityAudits = await tx.select({ action: platformAdminAuditEvents.action }).from(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.targetId, firstTenant));
      expect(capabilityAudits.map((event) => event.action)).toContain("client.capabilities.update");
      const widgetId = randomUUID();
      await tx.insert(widgetKeys).values({ id: widgetId, businessId: firstTenant, keyHash: `hash-${widgetId}`, status: "active" });
      const liveCallId = randomUUID();
      const liveSessionId = `live-${liveCallId}`;
      await tx.insert(calls).values({ id: liveCallId, businessId: firstTenant, provider: "openai_live", providerCallId: liveSessionId, transport: "voice", startedAt: new Date() });
      await tx.execute(sql`set local role lobbystack_worker`);
      const db = tx as unknown as Database;
      const contextProbe = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, async (inner) => await inner.execute<{ businessId: string; actorType: string }>(sql`select app.current_business_id() as "businessId", app.current_actor_type() as "actorType"`));
      expect(contextProbe.rows[0]).toEqual({ businessId: firstTenant, actorType: "worker" });
      await expect(findAvailability({ db }, { businessId: firstTenant, serviceId: randomUUID(), startsAt: new Date().toISOString(), timezone: "UTC" })).rejects.toMatchObject({ code: "tenant_capability_disabled", status: 403 });
      await expect(prepareLiveCallTransfer({ db }, { businessId: secondTenant, callId: liveCallId, sessionId: liveSessionId })).resolves.toBe("already_requested");
      await expect(prepareLiveCallTransfer({ db }, { businessId: firstTenant, callId: liveCallId, sessionId: "other_session" })).resolves.toBe("already_requested");
      await expect(prepareLiveCallTransfer({ db }, { businessId: firstTenant, callId: liveCallId, sessionId: liveSessionId })).resolves.toBe("capability_unavailable");
      await expect(prepareLiveCallTransfer({ db }, { businessId: firstTenant, callId: liveCallId, sessionId: liveSessionId })).resolves.toBe("already_requested");
      await expect(withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, (inner) => rescheduleAppointmentInTransaction(inner, { businessId: firstTenant, appointmentId: randomUUID(), startsAt: new Date().toISOString(), change: { source: "api", audit: { actorUserId: null, payload: {} } } }))).rejects.toMatchObject({ code: "tenant_capability_disabled", status: 403 });
      const widgetResolution = await tx.execute(sql`select * from app.resolve_business_by_widget_key(${`hash-${widgetId}`})`);
      expect(widgetResolution.rows).toHaveLength(0);
      const inbound = await receiveInboundSms({ db }, { businessId: firstTenant, providerMessageId: `SM${randomUUID().replaceAll("-", "")}`, from: "+14155550998", to: "+14155550991", body: "hello", payload: { From: "+14155550998", To: "+14155550991", Body: "hello" } });
      expect(inbound.messageId).toBeDefined();
      const smsSends = await tx.select({ id: outboxMessages.id }).from(outboxMessages).where(sql`${outboxMessages.businessId} = ${firstTenant}::uuid and ${outboxMessages.topic} = 'sms.send'`);
      expect(smsSends).toHaveLength(0);
      const finishedVoiceKey = `voice:${randomUUID()}`;
      const voiceAllowance = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, (inner) => reserveUsageInTransaction(inner, { businessId: firstTenant, usageKind: "voice_seconds", sourceKey: finishedVoiceKey }));
      expect(voiceAllowance).toMatchObject({ allowed: true, quantity: 120 });
      // A call in progress must not use up the month for the next caller.
      const overlappingVoiceAllowance = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, (inner) => reserveUsageInTransaction(inner, { businessId: firstTenant, usageKind: "voice_seconds", sourceKey: `voice:${randomUUID()}` }));
      expect(overlappingVoiceAllowance).toMatchObject({ allowed: true, quantity: 120 });
      await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, (inner) => correctUsageInTransaction(inner, { businessId: firstTenant, usageKind: "voice_seconds", sourceKey: finishedVoiceKey, quantity: 120 }));
      const exhaustedVoiceAllowance = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, (inner) => reserveUsageInTransaction(inner, { businessId: firstTenant, usageKind: "voice_seconds", sourceKey: `voice:${randomUUID()}` }));
      expect(exhaustedVoiceAllowance).toMatchObject({ allowed: false, errorCode: "voice_limit_reached" });

      await updateManagedOperationalLimits({ db }, { actorUserId: adminId, tenantId: firstTenant, requestId: randomUUID(), settings: { voiceMinutesLimit: 2, voiceCallCountLimit: null, maxConcurrentCalls: 1, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: false, warningThresholdPercent: 75, limitBehavior: "block_new_calls" } });
      const startedAt = new Date();
      const firstCallId = randomUUID(); const secondCallId = randomUUID(); const thirdCallId = randomUUID();
      await tx.execute(sql`reset role`);
      await tx.update(calls).set({ status: "completed", endedAt: startedAt }).where(eq(calls.id, liveCallId));
      await tx.insert(calls).values({ id: firstCallId, businessId: firstTenant, providerCallId: `ops-${firstCallId}`, transport: "telephone", startedAt });
      await tx.execute(sql`set local role lobbystack_worker`);
      const firstCallAdmission = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, async (inner) => await inner.execute<{ allowed: boolean }>(sql`select app.admit_operational_voice_call(${firstTenant}::uuid,${firstCallId}::uuid,${startedAt}::timestamptz) as allowed`));
      expect(firstCallAdmission.rows[0]?.allowed).toBe(true);
      await tx.execute(sql`reset role`);
      await tx.insert(calls).values({ id: secondCallId, businessId: firstTenant, providerCallId: `ops-${secondCallId}`, transport: "telephone", startedAt });
      await tx.execute(sql`set local role lobbystack_worker`);
      const secondCallAdmission = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, async (inner) => await inner.execute<{ allowed: boolean }>(sql`select app.admit_operational_voice_call(${firstTenant}::uuid,${secondCallId}::uuid,${startedAt}::timestamptz) as allowed`));
      expect(secondCallAdmission.rows[0]?.allowed).toBe(false);
      await tx.execute(sql`reset role`);
      await tx.delete(calls).where(eq(calls.id, secondCallId));
      await tx.update(calls).set({ endedAt: new Date(), status: "completed" }).where(eq(calls.id, firstCallId));
      await tx.insert(calls).values({ id: thirdCallId, businessId: firstTenant, providerCallId: `ops-${thirdCallId}`, transport: "telephone", startedAt });
      await tx.execute(sql`set local role lobbystack_worker`);
      const afterEndAdmission = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, async (inner) => await inner.execute<{ allowed: boolean }>(sql`select app.admit_operational_voice_call(${firstTenant}::uuid,${thirdCallId}::uuid,${startedAt}::timestamptz) as allowed`));
      expect(afterEndAdmission.rows[0]?.allowed).toBe(true);
      await tx.execute(sql`reset role`);
      await updateManagedOperationalLimits({ db }, { actorUserId: adminId, tenantId: firstTenant, requestId: randomUUID(), settings: { voiceMinutesLimit: 2, voiceCallCountLimit: 1, maxConcurrentCalls: null, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: false, warningThresholdPercent: 75, limitBehavior: "warn_only" } });
      await tx.execute(sql`set local role lobbystack_worker`);
      const warningOnlyVoice = await withBusinessTransaction(db, { businessId: firstTenant, actorType: "worker" }, (inner) => reserveUsageInTransaction(inner, { businessId: firstTenant, usageKind: "voice_seconds", sourceKey: `voice:${randomUUID()}` }));
      expect(warningOnlyVoice.allowed).toBe(true);
      await tx.execute(sql`reset role`);
      await tx.execute(sql`set local role lobbystack_app`);
      const sidOne = `PN${"a".repeat(32)}`; const sidTwo = `PN${"b".repeat(32)}`;
      const first = await assignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: firstTenant, e164: "+14155550991", providerPhoneId: sidOne, voiceEnabled: true, smsEnabled: false, replace: false, requestId: randomUUID() });
      expect(first).toMatchObject({ businessId: firstTenant, e164: "+14155550991", voiceEnabled: true, smsEnabled: false, status: "active" });
      await expect(assignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: secondTenant, e164: "+14155550991", providerPhoneId: sidOne, voiceEnabled: true, smsEnabled: false, replace: false, requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });

      const second = await assignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: firstTenant, e164: "+14155550992", providerPhoneId: sidTwo, voiceEnabled: true, smsEnabled: true, replace: true, requestId: randomUUID() });
      expect(second).toMatchObject({ e164: "+14155550992", status: "active" });
      await tx.execute(sql`reset role`);
      const numbers = await tx.select({ id: phoneNumbers.id, e164: phoneNumbers.e164, status: phoneNumbers.status, voiceEnabled: phoneNumbers.voiceEnabled, smsEnabled: phoneNumbers.smsEnabled }).from(phoneNumbers).where(eq(phoneNumbers.businessId, firstTenant));
      expect(numbers).toEqual(expect.arrayContaining([
        expect.objectContaining({ e164: "+14155550991", status: "unassigned", voiceEnabled: false, smsEnabled: false }),
        expect.objectContaining({ e164: "+14155550992", status: "active", voiceEnabled: true, smsEnabled: true }),
      ]));
      await tx.execute(sql`set local role lobbystack_app`);
      await expect(unassignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: secondTenant, phoneNumberId: second.id, requestId: randomUUID() })).rejects.toMatchObject({ status: 404 });
      const transferred = await assignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: secondTenant, e164: "+14155550991", providerPhoneId: sidOne, voiceEnabled: true, smsEnabled: false, replace: false, requestId: randomUUID() });
      expect(transferred.businessId).toBe(secondTenant);
      await tx.execute(sql`reset role`);
      const resolved = await tx.execute<{ tenant_id: string | null }>(sql`select app.resolve_lmc_live_business_by_phone('+14155550991') as tenant_id`);
      expect(resolved.rows[0]?.tenant_id).toBe(secondTenant);
      await tx.execute(sql`set local role lobbystack_app`);
      await expect(assignManagedPhoneNumber({ db }, { actorUserId: regularId, tenantId: secondTenant, e164: "+14155550993", providerPhoneId: `PN${"c".repeat(32)}`, voiceEnabled: true, smsEnabled: false, replace: false, requestId: randomUUID() })).rejects.toThrow();
      const move = (tenantId: string, toTenantId: string, phoneNumberId: string, actorUserId = adminId) => moveManagedPhoneNumber({ db }, { actorUserId, tenantId, toTenantId, phoneNumberId, requestId: randomUUID() });
      // Each of these leaves both numbers where they were.
      await expect(move(secondTenant, firstTenant, transferred.id)).rejects.toMatchObject({ status: 409 });
      await expect(move(firstTenant, secondTenant, transferred.id)).rejects.toMatchObject({ status: 404 });
      await expect(move(secondTenant, secondTenant, transferred.id)).rejects.toMatchObject({ status: 400 });
      await expect(move(secondTenant, firstTenant, transferred.id, regularId)).rejects.toThrow();
      await unassignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: firstTenant, phoneNumberId: second.id, requestId: randomUUID() });
      await expect(move(secondTenant, firstTenant, transferred.id)).resolves.toMatchObject({ tenantId: firstTenant, e164: "+14155550991" });
      await tx.execute(sql`reset role`);
      const moved = await tx.select({ businessId: phoneNumbers.businessId, status: phoneNumbers.status, voiceEnabled: phoneNumbers.voiceEnabled, smsEnabled: phoneNumbers.smsEnabled }).from(phoneNumbers).where(eq(phoneNumbers.id, transferred.id));
      expect(moved).toEqual([{ businessId: firstTenant, status: "active", voiceEnabled: true, smsEnabled: false }]);
      await tx.execute(sql`set local role lobbystack_app`);
      await move(firstTenant, secondTenant, transferred.id);
      await unassignManagedPhoneNumber({ db }, { actorUserId: adminId, tenantId: secondTenant, phoneNumberId: transferred.id, requestId: randomUUID() });
      await tx.execute(sql`reset role`);
      const audits = await tx.select({ action: platformAdminAuditEvents.action }).from(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.targetId, secondTenant));
      expect(audits.map((event) => event.action)).toContain("client.phone.unassign");
      const unassigned = await tx.select({ status: phoneNumbers.status, providerPhoneId: phoneNumbers.providerPhoneId }).from(phoneNumbers).where(eq(phoneNumbers.id, transferred.id));
      expect(unassigned[0]).toMatchObject({ status: "unassigned", providerPhoneId: sidOne.toUpperCase() });
    });
  });
});
