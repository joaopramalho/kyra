import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { businesses, calls, contacts, conversations, createDatabaseClient, inboxItems, outboxMessages } from "@lobbystack/db";

import { finishLiveCall, LIVE_CALL_PROVIDER, prepareLiveCallTransfer, recordLiveCallTransferResult } from "./liveCalls";
import { judgeTransferLeg, loadUnsettledLiveTransfer, settleLiveTransfer } from "./liveTransferOutcome";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Transfer outcome tests require an isolated local test database.");
}

describe("judgeTransferLeg", () => {
  it.each([
    [{ status: "completed", durationSeconds: 90 }, { kind: "answered" }],
    [{ status: "completed", durationSeconds: 6 }, { kind: "unanswered", reason: "short" }],
    [{ status: "in-progress", durationSeconds: null }, { kind: "connected" }],
    [{ status: "ringing", durationSeconds: null }, { kind: "ringing" }],
    [{ status: "no-answer", durationSeconds: 0 }, { kind: "unanswered", reason: "no_answer" }],
    [{ status: "busy", durationSeconds: 0 }, { kind: "unanswered", reason: "busy" }],
    [{ status: "failed", durationSeconds: 0 }, { kind: "unanswered", reason: "failed" }],
  ])("reads %j as %j", (leg, verdict) => expect(judgeTransferLeg(leg)).toEqual(verdict));
});

describe.skipIf(!testUrl)("live transfer outcomes against isolated PostgreSQL", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  let worker: ReturnType<typeof createDatabaseClient>;
  const created: string[] = [];
  beforeAll(() => {
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    worker = createDatabaseClient("lobbystack_worker");
  });
  afterAll(async () => {
    for (const id of created) await admin?.db.delete(businesses).where(eq(businesses.id, id));
    await Promise.all([admin, worker].map((client) => client?.pool.end()));
  });

  async function transferredCall() {
    const businessId = randomUUID(); const callId = randomUUID(); const sessionId = `live-${callId}`;
    created.push(businessId);
    await admin.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Transfer outcome fixture", timezone: "UTC", businessType: "test", status: "active" });
    const [contact] = await admin.db.insert(contacts).values({ businessId, phone: "+13055550117", name: "Tom" }).returning({ id: contacts.id });
    const [conversation] = await admin.db.insert(conversations).values({ businessId, contactId: contact!.id, channel: "voice" }).returning({ id: conversations.id });
    await admin.db.insert(calls).values({ id: callId, businessId, contactId: contact!.id, conversationId: conversation!.id, provider: LIVE_CALL_PROVIDER, providerCallId: sessionId, transport: "voice", startedAt: new Date() });
    const context = { db: worker.db }; const call = { businessId, callId };
    expect(await prepareLiveCallTransfer(context, { ...call, sessionId })).toBe("preparing");
    await recordLiveCallTransferResult(context, { ...call, result: "submitted" });
    const stored = async () => (await admin.db.select().from(calls).where(eq(calls.id, callId)))[0]!;
    const tasks = async () => await admin.db.select().from(inboxItems).where(eq(inboxItems.businessId, businessId));
    const finish = async () => {
      await recordLiveCallTransferResult(context, { ...call, result: "outcome_unknown" });
      await finishLiveCall(context, { ...call, seconds: 40, end: "transfer_outcome_unknown" });
    };
    return { context, call, stored, tasks, finish };
  }

  it("queues a durable check before the transfer is sent", async () => {
    const { call } = await transferredCall();
    const queued = await admin.db.select().from(outboxMessages).where(and(eq(outboxMessages.businessId, call.businessId), eq(outboxMessages.topic, "call.checkTransfer")));
    expect(queued).toMatchObject([{ aggregateId: call.callId, payload: { callId: call.callId, attempt: 0 } }]);
    expect(queued[0]!.availableAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("saves one urgent callback when nobody picked up after the call ended", async () => {
    const { context, call, stored, tasks, finish } = await transferredCall();
    await finish();
    expect(await loadUnsettledLiveTransfer(context, call)).toMatchObject({ ended: true, callerPhone: "+13055550117" });
    expect(await settleLiveTransfer(context, { ...call, settlement: { kind: "unanswered", reason: "no_answer" } })).toBe(true);
    expect(await settleLiveTransfer(context, { ...call, settlement: { kind: "unanswered", reason: "no_answer" } })).toBe(false);
    expect(await stored()).toMatchObject({ transferState: "unanswered", disposition: "transfer_no_answer" });
    expect(await tasks()).toMatchObject([{ status: "open", relatedCallId: call.callId, metadata: { urgency: "urgent", callbackPhone: "+13055550117" }, body: expect.stringContaining("nobody picked up") }]);
  });

  it("marks an answered transfer as handed over, without a callback", async () => {
    const { context, call, stored, tasks, finish } = await transferredCall();
    await finish();
    expect(await settleLiveTransfer(context, { ...call, settlement: { kind: "answered" } })).toBe(true);
    expect(await stored()).toMatchObject({ transferState: "completed", status: "transferred", disposition: "transferred" });
    expect(await tasks()).toEqual([]);
  });

  it("keeps how the call really ended when the receptionist picked it back up", async () => {
    const { context, call, stored } = await transferredCall();
    expect(await settleLiveTransfer(context, { ...call, settlement: { kind: "unanswered", reason: "busy" } })).toBe(true);
    await finishLiveCall(context, { ...call, seconds: 60, end: "caller_finished" });
    expect(await stored()).toMatchObject({ transferState: "unanswered", disposition: "caller_finished" });
  });

  it("asks the team to check when the outcome can't be confirmed", async () => {
    const { context, call, stored, tasks, finish } = await transferredCall();
    await finish();
    expect(await settleLiveTransfer(context, { ...call, settlement: { kind: "unconfirmed" } })).toBe(true);
    expect(await stored()).toMatchObject({ transferState: "unconfirmed" });
    expect((await tasks())[0]!.body).toContain("couldn't confirm");
  });

  it("doesn't settle another business's transfer", async () => {
    const one = await transferredCall(); const two = await transferredCall();
    expect(await settleLiveTransfer(one.context, { businessId: two.call.businessId, callId: one.call.callId, settlement: { kind: "answered" } })).toBe(false);
    expect(await one.stored()).toMatchObject({ transferState: "submitted" });
  });
});
