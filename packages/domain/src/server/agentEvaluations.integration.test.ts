import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agentEvaluationCalls, agentEvaluationRuns, appointments, businesses, businessMemberships, calls, contacts, conversations, createDatabaseClient, outboxMessages, phoneNumbers, services, staff, transcripts, users } from "@lobbystack/db";

import { advanceAgentEvaluation, listAgentEvaluations, startAgentEvaluation, stopAgentEvaluation, type AgentEvaluationCaller } from "./agentEvaluations";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Evaluation tests require an isolated local test database.");
}
const CALLER = "+13055550188";

describe.skipIf(!testUrl)("test calls against isolated PostgreSQL", () => {
  let admin: ReturnType<typeof createDatabaseClient>, app: ReturnType<typeof createDatabaseClient>, worker: ReturnType<typeof createDatabaseClient>;
  const businessIds: string[] = [], userIds: string[] = [];
  beforeAll(() => {
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    app = createDatabaseClient("lobbystack_app");
    worker = createDatabaseClient("lobbystack_worker");
  });
  afterAll(async () => {
    for (const id of businessIds) {
      await admin.db.delete(appointments).where(eq(appointments.businessId, id));
      await admin.db.delete(businesses).where(eq(businesses.id, id));
    }
    for (const id of userIds) await admin.db.delete(users).where(eq(users.id, id));
    await Promise.all([admin, app, worker].map((client) => client?.pool.end()));
  });

  async function fixture() {
    const businessId = randomUUID(); businessIds.push(businessId);
    await admin.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Test calls", timezone: "UTC", businessType: "test", status: "active" });
    const user = async (platform: boolean) => {
      const id = randomUUID(); userIds.push(id);
      await admin.db.insert(users).values({ id, email: `${id}@eval.invalid`, normalizedEmail: `${id}@eval.invalid`, emailVerified: true, ...(platform ? { platformRole: "platform_admin", twoFactorEnabled: true } : {}) });
      return id;
    };
    const actorUserId = await user(true), ownerId = await user(false);
    await admin.db.insert(businessMemberships).values({ businessId, userId: ownerId, role: "business_owner", status: "active" });
    const e164 = `+1786${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
    await admin.db.insert(phoneNumbers).values({ businessId, e164, providerPhoneId: `PN${randomUUID().replaceAll("-", "").toUpperCase()}`, status: "active", voiceEnabled: true });
    const [contact] = await admin.db.insert(contacts).values({ businessId, phone: CALLER }).returning();
    const [person] = await admin.db.insert(staff).values({ businessId, name: "Sam", timezone: "UTC" }).returning();
    const [service] = await admin.db.insert(services).values({ businessId, name: "Repair", slug: "repair", durationMinutes: 60 }).returning();
    /** What our own side records when the simulated customer phones in. */
    const answerCall = async (values: { booking?: boolean; address?: boolean; disposition?: string }) => {
      const [conversation] = await admin.db.insert(conversations).values({ businessId, contactId: contact!.id, channel: "voice" }).returning();
      const [call] = await admin.db.insert(calls).values({ businessId, contactId: contact!.id, conversationId: conversation!.id, provider: "openai_live", providerCallId: randomUUID(), transport: "voice", status: "completed", startedAt: new Date(Date.now() + 1_000), endedAt: new Date(Date.now() + 60_000), disposition: values.disposition ?? "caller_finished" }).returning();
      await admin.db.insert(transcripts).values({ businessId, callId: call!.id, sequence: 1, speaker: "assistant", text: "Hello!", final: true });
      if (values.booking) await admin.db.insert(appointments).values({ businessId, contactId: contact!.id, staffId: person!.id, serviceId: service!.id, startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 90_000_000), timezone: "UTC", sourceChannel: "voice", originCallId: call!.id, ...(values.address ? { serviceLocation: { line1: "1450 Brickell Avenue" } } : {}) });
      return call!.id;
    };
    const step = async (runId: string, tick: number, caller?: AgentEvaluationCaller, judge = vi.fn(async () => ({ verdict: "passed" as const, reason: "Handled well." }))) =>
      await advanceAgentEvaluation({ db: worker.db }, { caller, judge }, { businessId, runId, tick });
    return { businessId, actorUserId, ownerId, e164, answerCall, step, start: async (scenarioIds: string[]) => (await startAgentEvaluation({ db: app.db }, { actorUserId, tenantId: businessId, scenarioIds })).runId };
  }
  const done = { state: "done" as const, durationSeconds: 60, credits: 420, endedBecause: null, transcript: [{ speaker: "caller" as const, text: "Hi, I need a repair.", at: 3 }] };
  const fakeCaller = (onPlace: () => Promise<unknown>) => ({
    placeCall: vi.fn(async () => { await onPlace(); return { conversationId: randomUUID(), callerNumber: CALLER }; }),
    readCall: vi.fn(async () => done),
  });

  it("places each call once, grades it and gives the booked time back", async () => {
    const f = await fixture();
    const runId = await f.start(["booking_full_address", "goodbye"]);
    let placed = 0;
    const caller = fakeCaller(async () => { placed += 1; await f.answerCall(placed === 1 ? { booking: true, address: true } : { disposition: "caller_hung_up" }); });
    for (let tick = 0; tick < 5; tick += 1) await f.step(runId, tick, caller);

    expect(caller.placeCall).toHaveBeenCalledTimes(2);
    expect(caller.placeCall).toHaveBeenCalledWith(expect.objectContaining({ toNumber: f.e164, language: "en" }));
    const result = await listAgentEvaluations({ db: app.db }, { actorUserId: f.actorUserId, runId });
    expect(result.runs.find((run) => run.id === runId)).toMatchObject({ status: "completed", total: 2, finished: 2, passed: 1, failed: 1 });
    expect(result.calls[0]).toMatchObject({ verdict: "passed", reason: "Handled well.", providerCredits: 420, transcript: done.transcript, checks: [{ id: "answered", passed: true }, { id: "booked", passed: true }, { id: "address_saved", passed: true }] });
    // The model liked the call, but our records show the caller had to hang up.
    expect(result.calls[1]).toMatchObject({ verdict: "failed", checks: expect.arrayContaining([{ id: "receptionist_hung_up", passed: false }]) });
    const [visit] = await admin.db.select().from(appointments).where(eq(appointments.businessId, f.businessId));
    expect(visit!.status).toBe("canceled");
    const queued = await admin.db.select().from(outboxMessages).where(eq(outboxMessages.businessId, f.businessId));
    expect(queued.some((row) => row.topic === "calendar.syncAppointment" && row.payload.action === "cancel")).toBe(true);
  });

  it("fails a booking without an address, and a call nobody answered", async () => {
    const f = await fixture();
    const runId = await f.start(["booking_partial_address", "price_question"]);
    let placed = 0;
    const caller = fakeCaller(async () => { placed += 1; if (placed === 1) await f.answerCall({ booking: true }); });
    for (let tick = 0; tick < 5; tick += 1) await f.step(runId, tick, caller);
    const { calls: rows } = await listAgentEvaluations({ db: app.db }, { actorUserId: f.actorUserId, runId });
    expect(rows[0]).toMatchObject({ verdict: "failed", checks: expect.arrayContaining([{ id: "address_saved", passed: false }]) });
    expect(rows[1]).toMatchObject({ verdict: "failed", checks: [{ id: "answered", passed: false }], callId: null });
  });

  it("stops at once when test calls aren't set up, and never dials twice", async () => {
    const f = await fixture();
    const first = await f.start(["goodbye", "silence"]);
    await f.step(first, 0, undefined);
    expect((await listAgentEvaluations({ db: app.db }, { actorUserId: f.actorUserId, runId: first })).runs.find((run) => run.id === first)).toMatchObject({ status: "failed", errorCode: "not_configured" });

    const second = await f.start(["goodbye", "silence"]);
    const refuse = { placeCall: vi.fn(async () => { throw Object.assign(new Error("no"), { code: "no_phone_number", stopsRun: true }); }), readCall: vi.fn() };
    await f.step(second, 0, refuse);
    const result = await listAgentEvaluations({ db: app.db }, { actorUserId: f.actorUserId, runId: second });
    expect(result.runs.find((run) => run.id === second)).toMatchObject({ status: "failed", errorCode: "no_phone_number" });
    expect(result.calls.map((call) => call.status)).toEqual(["error", "skipped"]);

    // The worker died right after claiming: the call may be on the line, so it isn't placed again.
    const third = await f.start(["goodbye"]);
    await admin.db.update(agentEvaluationCalls).set({ status: "calling", startedAt: new Date() }).where(eq(agentEvaluationCalls.runId, third));
    const caller = fakeCaller(async () => undefined);
    expect(await f.step(third, 1, caller)).toBe("waiting");
    expect(caller.placeCall).not.toHaveBeenCalled();
  });

  it("allows one run per client, and stopping skips what is left", async () => {
    const f = await fixture();
    const runId = await f.start(["goodbye", "silence"]);
    await expect(f.start(["goodbye"])).rejects.toMatchObject({ status: 409, code: "already_running" });
    expect(await stopAgentEvaluation({ db: app.db }, { actorUserId: f.actorUserId, runId })).toEqual({ skipped: 2 });
    expect(await f.step(runId, 0, fakeCaller(async () => undefined))).toBe("finished");
  });

  it("keeps runs from the client's own people", async () => {
    const f = await fixture();
    await f.start(["goodbye"]);
    await expect(listAgentEvaluations({ db: app.db }, { actorUserId: f.ownerId })).rejects.toThrow();
    await expect(startAgentEvaluation({ db: app.db }, { actorUserId: f.ownerId, tenantId: f.businessId, scenarioIds: ["goodbye"] })).rejects.toThrow();
    const client = await app.pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.user_id',$1,true), set_config('app.current_user_id',$1,true), set_config('app.business_id',$2,true), set_config('app.current_business_id',$2,true)", [f.ownerId, f.businessId]);
      expect((await client.query("select id from agent_evaluation_runs")).rowCount).toBe(0);
      await client.query("rollback");
    } finally { client.release(); }
    expect(await admin.db.select().from(agentEvaluationRuns).where(eq(agentEvaluationRuns.businessId, f.businessId))).toHaveLength(1);
  });
});
