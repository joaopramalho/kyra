import type * as AuthModule from "@/lib/auth";
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userId: "", report: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...await original<typeof AuthModule>(),
  getSession: async () => ({ user: { id: state.userId, email: "operator@example.invalid", name: "Operator" }, session: { id: "session", userId: state.userId, expiresAt: new Date(Date.now() + 60_000) } }),
}));
vi.mock("@/lib/error-reporting", () => ({ reportServerError: state.report }));

import { businesses, businessMemberships, calls, contacts, conversations, createDatabaseClient, storageObjects, users } from "@lobbystack/db";
import { createBusiness } from "@lobbystack/domain";
import { getAppDatabase, getWorkerDatabase } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";
import { GET as listCalls, POST as startCall } from "./calls/route";
import { GET as getCall } from "./calls/[callId]/route";
import { GET as getRecording } from "./calls/[callId]/recording/route";
import { GET as listContacts } from "./contacts/route";
import { GET as getContact } from "./contacts/[contactId]/route";
import { DELETE as deleteRule, GET as listRules, PATCH as updateRule, POST as createRule } from "./rules/route";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) {
  throw new Error("Operator route integration tests require an isolated local test database.");
}

const PARALLEL = 24;
const owner = randomUUID();
const viewer = randomUUID();
const outsider = randomUUID();
let businessId = "";
let otherBusinessId = "";
let callId = "";
let contactId = "";
let admin: ReturnType<typeof createDatabaseClient>;

const request = (path: string, init: { method?: string; body?: unknown; business?: string } = {}) => new Request(
  `https://app.example.test/api/${path}?businessId=${init.business ?? businessId}`,
  { method: init.method ?? "GET", ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) },
);

describe.skipIf(!testUrl)("operator routes against PostgreSQL", () => {
  beforeAll(async () => {
    vi.stubEnv("LMC_PILOT_MODE", "false");
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    for (const id of [owner, viewer, outsider]) {
      await admin.db.insert(users).values({ id, email: `${id}@example.invalid`, normalizedEmail: `${id}@example.invalid`, emailVerified: true });
    }
    const business = { timezone: "America/New_York", businessType: "hvac" };
    businessId = (await createBusiness(createDomainContext(), { ...business, userId: owner, name: "Route Co" })).businessId;
    otherBusinessId = (await createBusiness(createDomainContext(), { ...business, userId: outsider, name: "Other Co" })).businessId;
    await admin.db.insert(businessMemberships).values({ businessId, userId: viewer, role: "viewer", status: "active" });
    const [contact] = await admin.db.insert(contacts).values({ businessId, name: "Caller", phone: "+15555550123" }).returning();
    contactId = contact!.id;
    const [conversation] = await admin.db.insert(conversations).values({ businessId, contactId, channel: "voice", status: "open", automationState: "ai_active" }).returning();
    const [recording] = await admin.db.insert(storageObjects).values({ businessId, objectKey: `${businessId}/recording/${randomUUID()}.wav`, purpose: "recording", fileName: "call.wav", contentType: "audio/wav", contentLength: 4, status: "ready" }).returning();
    const [call] = await admin.db.insert(calls).values({ businessId, contactId, conversationId: conversation!.id, provider: "twilio", providerCallId: `CA${randomUUID()}`, transport: "voice", startedAt: new Date(), recordingObjectId: recording!.id }).returning();
    callId = call!.id;
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await getAppDatabase().pool.end();
    await getWorkerDatabase().pool.end();
    for (const id of [owner, viewer, outsider]) await admin.db.update(users).set({ activeBusinessId: null }).where(eq(users.id, id));
    for (const id of [businessId, otherBusinessId]) if (id) await admin.db.delete(businesses).where(eq(businesses.id, id));
    for (const id of [owner, viewer, outsider]) await admin.db.delete(users).where(eq(users.id, id));
    await admin.pool.end();
  });
  beforeEach(() => { state.userId = owner; state.report.mockReset(); });

  const reads: Array<[string, (business?: string) => Promise<Response>]> = [
    ["contacts", (business) => listContacts(request("contacts", { ...(business ? { business } : {}) }))],
    ["contacts/[contactId]", (business) => getContact(request("contacts/x", { ...(business ? { business } : {}) }), { params: Promise.resolve({ contactId }) })],
    ["calls", (business) => listCalls(request("calls", { ...(business ? { business } : {}) }))],
    ["calls/[callId]", (business) => getCall(request("calls/x", { ...(business ? { business } : {}) }), { params: Promise.resolve({ callId }) })],
    ["calls/[callId]/recording", (business) => getRecording(request("calls/x/recording", { ...(business ? { business } : {}) }), { params: Promise.resolve({ callId }) })],
    ["rules", (business) => listRules(request("rules", { ...(business ? { business } : {}) }))],
  ];

  it.each(reads)("answers %s when requests outnumber the connection pool", async (_name, read) => {
    expect(getAppDatabase().pool.options.max).toBe(12);
    const responses = await Promise.all(Array.from({ length: PARALLEL }, () => read()));
    expect(responses.map((response) => response.status)).toEqual(Array(PARALLEL).fill(200));
  });

  it.each(reads)("lets a viewer read %s and refuses another tenant", async (_name, read) => {
    state.userId = viewer;
    expect((await read()).status).toBe(200);
    expect((await read(otherBusinessId)).status).toBe(403);
    state.userId = outsider;
    expect((await read()).status).toBe(403);
  });

  it("keeps rule changes and manual calls to administrators", async () => {
    const created = await createRule(request("rules", { method: "POST", body: { title: "Hours", content: "Open late." } }));
    expect(created.status).toBe(201);
    const ruleId = await created.json() as string;
    const call = { providerCallId: `CA${randomUUID()}`, from: "+15555550124", to: "+15555550125" };
    const changes = () => [
      createRule(request("rules", { method: "POST", body: { title: "No", content: "No." } })),
      updateRule(request("rules", { method: "PATCH", body: { ruleId, active: false } })),
      updateRule(request("rules", { method: "PATCH", body: { ruleIds: [ruleId] } })),
      deleteRule(request("rules", { method: "DELETE", body: { ruleId } })),
      startCall(request("calls", { method: "POST", body: call })),
    ];
    for (const userId of [viewer, outsider]) {
      state.userId = userId;
      expect((await Promise.all(changes())).map((response) => response.status)).toEqual(Array(5).fill(403));
    }
    state.userId = owner;
    expect((await startCall(request("calls", { method: "POST", body: call }))).status).toBe(201);
    expect((await updateRule(request("rules", { method: "PATCH", body: { ruleId, active: false } }))).status).toBe(200);
    expect((await deleteRule(request("rules", { method: "DELETE", body: { ruleId } }))).status).toBe(200);
  });
});
