import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appointments, businesses, businessMemberships, calls, contacts, createDatabaseClient, inboxItems, operatorNotificationDeliveries, outboxMessages, scrubPublishedOutboxContent, services, staff, storageObjects, tenantOperationalLimits, unitEconomicsEvents, users, withBusinessTransaction } from "@lobbystack/db";
import { cancelAppointmentInTransaction } from "./booking";
import { finishLiveCall, startLivePhoneCall, type LiveCallEnd } from "./liveCalls";
import { loadUnsavedLiveRecording } from "./liveRecording";
import { recordUnansweredCall, takeMessageForStaff } from "./receptionistActions";
import { closeAbandonedLiveCalls } from "./voiceRecovery";

const databaseUrl = process.env.LMC_TEST_DATABASE_URL;
const workerUrl = process.env.LOBBYSTACK_WORKER_DATABASE_URL;
const suite = databaseUrl && workerUrl ? describe : describe.skip;

suite("nothing about a call gets lost", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  let worker: ReturnType<typeof createDatabaseClient>;
  const businessId = randomUUID();
  const ownerId = randomUUID();
  const context = () => ({ db: worker.db });
  const alerts = () => admin.db.select().from(operatorNotificationDeliveries).where(eq(operatorNotificationDeliveries.businessId, businessId));

  beforeAll(async () => {
    if (!new URL(databaseUrl!).pathname.toLowerCase().includes("test")) throw new Error("Use a dedicated test database.");
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: databaseUrl! });
    worker = createDatabaseClient("lobbystack_worker", { LOBBYSTACK_WORKER_DATABASE_URL: workerUrl! });
    await admin.db.insert(users).values({ id: ownerId, email: `${ownerId}@example.invalid`, normalizedEmail: `${ownerId}@example.invalid`, emailVerified: true });
    await admin.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Reliability fixture", timezone: "America/New_York", businessType: "test", status: "active", deploymentMode: "cloud", onboardingStage: "managed_active", lmcVoiceEnabled: true });
    await admin.db.insert(businessMemberships).values({ businessId, userId: ownerId, role: "business_owner", status: "active" });
  });
  afterAll(async () => {
    await admin.db.delete(businesses).where(eq(businesses.id, businessId));
    await admin.db.delete(users).where(eq(users.id, ownerId));
    await Promise.all([admin.pool.end(), worker.pool.end()]);
  });

  it("puts everything needed to call back in the alert, and keeps an earlier emergency", async () => {
    const call = await startLivePhoneCall(context(), { businessId, sessionId: `rtc_${randomUUID()}`, from: "+14155550100", to: "+14155550199" });
    const base = { businessId, callId: call.callId, conversationId: call.conversationId, channel: "voice" as const, callbackPhone: "+14155550100" };
    await takeMessageForStaff(context(), { ...base, message: "Possible emergency (gas).", urgency: "urgent" });
    await takeMessageForStaff(context(), { ...base, message: "Furnace is out, please call.", callerName: "Dana Reed" });
    const sent = await alerts();
    expect(sent.find((row) => row.eventKind === "emergency")).toMatchObject({ subject: "URGENT: message from +14155550100" });
    const message = sent.find((row) => row.eventKind === "voiceMessage")!;
    expect(message.subject).toBe("New message from Dana Reed");
    for (const part of ["Dana Reed", "+14155550100", "Furnace is out"]) expect(message.body).toContain(part);
    const items = await admin.db.select().from(inboxItems).where(eq(inboxItems.relatedCallId, call.callId));
    expect(items).toHaveLength(1);
    expect(items[0]!.body).toContain("Furnace is out");
    expect(items[0]!.body).toContain("Possible emergency (gas).");
    expect(items[0]!.metadata).toMatchObject({ urgency: "urgent" });
  });

  it("records a call LMC turned away", async () => {
    await recordUnansweredCall(context(), { businessId, reason: "usage_limit", from: "+14155550177" });
    const items = await admin.db.select().from(inboxItems).where(eq(inboxItems.businessId, businessId));
    expect(items.some((item) => item.title.includes("+14155550177") && item.body?.includes("Missed call."))).toBe(true);
    expect((await alerts()).some((row) => row.body?.includes("+14155550177"))).toBe(true);
  });

  it("says whether the month's calls or the calls at once ran out", async () => {
    const start = (sessionId: string) => startLivePhoneCall(context(), { businessId, sessionId, from: "+14155550181", to: "+14155550199" });
    await start(`rtc_${randomUUID()}`);
    const limit = { businessId, limitBehavior: "block_new_calls", updatedByUserId: ownerId, unlimitedVoiceMinutes: true };
    try {
      await admin.db.insert(tenantOperationalLimits).values({ ...limit, unlimitedVoiceCalls: true, maxConcurrentCalls: 1 });
      await expect(start(`rtc_${randomUUID()}`)).rejects.toMatchObject({ status: 402, code: "concurrent_call_limit_reached" });
      await admin.db.update(tenantOperationalLimits).set({ unlimitedVoiceCalls: false, voiceCallCountLimit: 1 }).where(eq(tenantOperationalLimits.businessId, businessId));
      await expect(start(`rtc_${randomUUID()}`)).rejects.toMatchObject({ status: 402, code: "operational_call_limit_reached" });
    } finally {
      await admin.db.delete(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, businessId));
    }
    await recordUnansweredCall(context(), { businessId, reason: "concurrent_limit", from: "+14155550181" });
    const alert = (await alerts()).find((row) => row.body?.includes("+14155550181"))!;
    expect(alert.body).toContain("already in progress");
    expect(alert.body).not.toContain("monthly");
  });

  it("never treats two hidden callers as the same person", async () => {
    const [first, second] = [await startLivePhoneCall(context(), { businessId, sessionId: `rtc_${randomUUID()}`, from: "unknown", to: "+14155550199" }), await startLivePhoneCall(context(), { businessId, sessionId: `rtc_${randomUUID()}`, from: "+266696687", to: "+14155550199" })];
    const rows = await admin.db.select({ contactId: calls.contactId, phone: contacts.phone }).from(calls).innerJoin(contacts, eq(contacts.id, calls.contactId)).where(inArray(calls.id, [first.callId, second.callId]));
    expect(new Set(rows.map((row) => row.contactId)).size).toBe(2);
    expect(rows.every((row) => row.phone === null)).toBe(true);
  });

  it("clears codes from emails sent over a day ago, and nothing else", async () => {
    const dispatcher = createDatabaseClient("lobbystack_dispatcher", { LOBBYSTACK_DISPATCHER_DATABASE_URL: process.env.LOBBYSTACK_DISPATCHER_DATABASE_URL! });
    const row = async (topic: string, publishedAt: Date | null) => (await admin.db.insert(outboxMessages).values({ topic, businessId, aggregateType: "test", dedupeKey: randomUUID(), payload: { code: "123456" }, publishedAt }).returning({ id: outboxMessages.id }))[0]!.id;
    const old = new Date(Date.now() - 25 * 60 * 60_000);
    const ids = [await row("email.send", old), await row("email.send", new Date()), await row("email.send", null), await row("webhook.deliver", old)];
    try { await scrubPublishedOutboxContent(dispatcher.db); } finally { await dispatcher.pool.end(); }
    const payloads = await Promise.all(ids.map(async (id) => (await admin.db.select().from(outboxMessages).where(eq(outboxMessages.id, id)))[0]!.payload));
    expect(payloads).toEqual([{ scrubbed: true }, { code: "123456" }, { code: "123456" }, { code: "123456" }]);
    await admin.db.delete(outboxMessages).where(inArray(outboxMessages.id, ids));
  });

  it("closes a call whose worker died, but not a recent one", async () => {
    const [old, recent] = await Promise.all(["+14155550111", "+14155550112"].map((from) => startLivePhoneCall(context(), { businessId, sessionId: `rtc_${randomUUID()}`, from, to: "+14155550199" })));
    await admin.db.update(calls).set({ startedAt: new Date(Date.now() - 40 * 60_000) }).where(eq(calls.id, old!.callId));
    expect(await closeAbandonedLiveCalls(context(), { businessId })).toEqual([old!.callId]);
    expect(await closeAbandonedLiveCalls(context(), { businessId })).toEqual([]);
    const [closed] = await admin.db.select().from(calls).where(eq(calls.id, old!.callId));
    expect(closed).toMatchObject({ disposition: "connection_lost" });
    expect(closed!.endedAt).not.toBeNull();
    expect((await admin.db.select().from(calls).where(eq(calls.id, recent!.callId)))[0]!.endedAt).toBeNull();
  });

  describe("a call that ends", () => {
    const followUps = async (callId: string) => ({
      items: await admin.db.select().from(inboxItems).where(eq(inboxItems.relatedCallId, callId)),
      alerts: (await alerts()).filter((row) => row.body?.includes("cut off")),
    });
    const start = async (from: string) => await startLivePhoneCall(context(), { businessId, sessionId: `rtc_${randomUUID()}`, from, to: "+14155550199" });
    const sentTo = async (callId: string, from: string) => (await followUps(callId)).alerts.filter((row) => row.body?.includes(from));

    it.each([["connection_lost", "+14155550131"], ["session_expired", "+14155550132"]] as Array<[LiveCallEnd, string]>)("asks once for a callback after %s", async (end, from) => {
      const { callId } = await start(from);
      expect(await finishLiveCall(context(), { businessId, callId, seconds: 20, end })).toBe(true);
      expect(await finishLiveCall(context(), { businessId, callId, seconds: 20, end })).toBe(false);
      expect((await followUps(callId)).items).toHaveLength(1);
      expect(await sentTo(callId, from)).toHaveLength(1);
    });

    it("asks once when closing the record failed the first time", async () => {
      const { callId } = await start("+14155550133");
      // The first attempt saves the request, then can't close the call.
      await expect(finishLiveCall(context(), { businessId, callId, seconds: 20, end: "connection_lost", endedAt: new Date(Number.NaN) })).rejects.toThrow();
      expect((await followUps(callId)).items).toHaveLength(1);
      expect(await finishLiveCall(context(), { businessId, callId, seconds: 20, end: "connection_lost" })).toBe(true);
      expect((await followUps(callId)).items).toHaveLength(1);
      expect(await sentTo(callId, "+14155550133")).toHaveLength(1);
    });

    it("stays open when its cost can't be recorded, so finishing it again records everything", async () => {
      const { callId } = await start("+14155550143");
      const recorded = async () => ({
        prices: await admin.db.select().from(outboxMessages).where(eq(outboxMessages.dedupeKey, `call:${callId}:live-price`)),
        costs: await admin.db.select().from(unitEconomicsEvents).where(eq(unitEconomicsEvents.eventKey, `voice_ai:live_session:${callId}`)),
      });
      await admin.db.execute(sql.raw(`alter table unit_economics_events add constraint test_refuse_cost check (event_key <> 'voice_ai:live_session:${callId}') not valid`));
      try {
        await expect(finishLiveCall(context(), { businessId, callId, seconds: 60, end: "caller_hung_up" })).rejects.toThrow();
      } finally {
        await admin.db.execute(sql`alter table unit_economics_events drop constraint test_refuse_cost`);
      }
      expect((await admin.db.select().from(calls).where(eq(calls.id, callId)))[0]!.endedAt).toBeNull();
      expect(await finishLiveCall(context(), { businessId, callId, seconds: 60, end: "caller_hung_up" })).toBe(true);
      expect((await recorded()).prices).toHaveLength(1);
      expect((await recorded()).costs).toHaveLength(1);
    });

    it("adds to a message the caller already left, without renaming it", async () => {
      const { callId, conversationId } = await start("+14155550134");
      await takeMessageForStaff(context(), { businessId, callId, conversationId, channel: "voice", message: "Leak under the sink.", callerName: "Dana Reed", callbackPhone: "+14155550135" });
      await finishLiveCall(context(), { businessId, callId, seconds: 20, end: "connection_lost" });
      const { items } = await followUps(callId);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ title: "Voice message from Dana Reed", metadata: { callerName: "Dana Reed", callbackPhone: "+14155550135" } });
      expect(items[0]!.body).toContain("Leak under the sink.");
      expect(items[0]!.body).toContain("cut off");
    });

    it("doesn't ask after a normal ending, a goodbye, a transfer or a browser call", async () => {
      const [hungUp, goodbye, transferred, browser] = [await start("+14155550136"), await start("+14155550137"), await start("+14155550138"), await start("+14155550139")];
      await finishLiveCall(context(), { businessId, callId: hungUp!.callId, seconds: 20, end: "caller_hung_up" });
      await finishLiveCall(context(), { businessId, callId: goodbye!.callId, seconds: 20, end: "connection_lost", closing: true });
      await admin.db.update(calls).set({ transferState: "submitted" }).where(eq(calls.id, transferred!.callId));
      await finishLiveCall(context(), { businessId, callId: transferred!.callId, seconds: 20, end: "connection_lost" });
      await finishLiveCall(context(), { businessId, callId: browser!.callId, seconds: 20, end: "connection_lost", channel: "web_voice" });
      for (const { callId } of [hungUp!, goodbye!, transferred!, browser!]) expect((await followUps(callId)).items).toHaveLength(0);
    });

    it("asks once for a call whose worker died, but never for a blocked caller", async () => {
      const [lost, blocked] = [await start("+14155550141"), await start("+14155550142")];
      const old = new Date(Date.now() - 40 * 60_000);
      await admin.db.update(calls).set({ startedAt: old }).where(eq(calls.id, lost.callId));
      await admin.db.update(calls).set({ startedAt: old, status: "blocked", disposition: "blocked_contact" }).where(eq(calls.id, blocked.callId));
      await closeAbandonedLiveCalls(context(), { businessId });
      await closeAbandonedLiveCalls(context(), { businessId });
      expect((await followUps(lost.callId)).items).toHaveLength(1);
      expect(await sentTo(lost.callId, "+14155550141")).toHaveLength(1);
      expect((await followUps(blocked.callId)).items).toHaveLength(0);
      const queued = await admin.db.select().from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), eq(outboxMessages.topic, "call.saveRecording"), inArray(outboxMessages.aggregateId, [lost.callId, blocked.callId])));
      expect(queued).toMatchObject([{ aggregateId: lost.callId, payload: { callId: lost.callId, attempt: 0 } }]);
      const sessionId = (await admin.db.select().from(calls).where(eq(calls.id, lost.callId)))[0]!.providerCallId;
      expect(await loadUnsavedLiveRecording(context(), { businessId, callId: lost.callId })).toEqual({ sessionId });
      const [saved] = await admin.db.insert(storageObjects).values({ businessId, objectKey: `${businessId}/${lost.callId}.wav`, purpose: "recording", fileName: "call.wav", contentType: "audio/wav", contentLength: 1, status: "ready" }).returning();
      await admin.db.update(calls).set({ recordingObjectId: saved!.id }).where(eq(calls.id, lost.callId));
      expect(await loadUnsavedLiveRecording(context(), { businessId, callId: lost.callId })).toBeNull();
      expect((await admin.db.select().from(calls).where(eq(calls.id, blocked.callId)))[0]).toMatchObject({ status: "blocked", disposition: "blocked_contact" });
    });
  });

  it("answers one call once when its webhook arrives twice at the same time", async () => {
    const start = (sessionId: string) => startLivePhoneCall(context(), { businessId, sessionId, from: "+14155550191", to: "+14155550199" });
    const sessionId = `rtc_${randomUUID()}`;
    // Two calls from one new number share its contact too, so none of these may fail.
    const started = await Promise.all([start(sessionId), start(sessionId), start(sessionId), start(`rtc_${randomUUID()}`)]);
    expect(started.slice(0, 3).map((call) => call.duplicate).sort()).toEqual([false, true, true]);
    expect(new Set(started.map((call) => call.callId)).size).toBe(2);
    const rows = await admin.db.select({ contactId: calls.contactId }).from(calls).where(inArray(calls.id, started.map((call) => call.callId)));
    expect(new Set(rows.map((row) => row.contactId)).size).toBe(1);
  });

  it("tells the owner when a customer cancels, but not when the team does", async () => {
    const [contact] = await admin.db.insert(contacts).values({ businessId, name: "Sam Cole", phone: "+14155550122" }).returning();
    const [service] = await admin.db.insert(services).values({ businessId, name: "AC repair", slug: "ac-repair", durationMinutes: 60 }).returning();
    const [person] = await admin.db.insert(staff).values({ businessId, name: "Tech", timezone: "America/New_York" }).returning();
    const make = async (startsAt: Date) => (await admin.db.insert(appointments).values({ businessId, contactId: contact!.id, serviceId: service!.id, staffId: person!.id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), timezone: "America/New_York", status: "confirmed", sourceChannel: "voice" }).returning())[0]!.id;
    const [byCaller, byTeam] = [await make(new Date("2030-01-07T15:00:00Z")), await make(new Date("2030-01-08T15:00:00Z"))];
    await withBusinessTransaction(worker.db, { businessId, actorType: "worker" }, (tx) => cancelAppointmentInTransaction(tx, { businessId, appointmentId: byCaller, change: { source: "caller" } }));
    await withBusinessTransaction(worker.db, { businessId, actorType: "worker" }, (tx) => cancelAppointmentInTransaction(tx, { businessId, appointmentId: byTeam, change: { source: "operator", userId: ownerId } }));
    const sent = (await alerts()).filter((row) => row.eventKind === "appointment");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ subject: "Appointment canceled: AC repair, Mon, Jan 7 at 10:00 AM" });
    expect(sent[0]!.body).toContain("Sam Cole, +14155550122");
  });
});
