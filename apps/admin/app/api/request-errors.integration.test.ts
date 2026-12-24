import type * as AuthModule from "@/lib/auth";
import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userId: "", report: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...await original<typeof AuthModule>(),
  getSession: async () => ({ user: { id: state.userId, email: `${state.userId}@example.invalid`, name: "Operator" }, session: { id: "session", userId: state.userId, expiresAt: new Date(Date.now() + 60_000) } }),
}));
vi.mock("@/lib/error-reporting", () => ({ reportServerError: state.report }));
vi.mock("@/lib/storage", () => ({ getStorageProvider: () => ({ headObject: async () => null }) }));

import { businesses, businessMemberships, createDatabaseClient, outboxMessages, businessInvitations, users } from "@lobbystack/db";
import { createBusiness, inviteMember } from "@lobbystack/domain";
import { getAppDatabase } from "@/lib/api-helpers";
import { getAuthDatabase } from "@/lib/auth";
import { createDomainContext } from "@/lib/domain-context";
import * as affiliate from "./affiliate/route";
import * as agent from "./agent/route";
import * as analytics from "./analytics/route";
import * as checkout from "./billing/checkout/route";
import * as business from "./businesses/route";
import * as switchBusiness from "./businesses/switch/route";
import * as catalog from "./catalog/route";
import * as contacts from "./contacts/route";
import * as knowledge from "./knowledge/route";
import * as snippets from "./knowledge/snippets/route";
import * as rules from "./rules/route";
import * as team from "./team/route";
import * as acceptInvitation from "./team/accept/route";
import * as uploads from "./uploads/route";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) {
  throw new Error("Request error integration tests require an isolated local test database.");
}

const userId = randomUUID();
const expiredToken = randomUUID();
const absent = randomUUID();
let businessId = "";
let admin: ReturnType<typeof createDatabaseClient>;

type Handler = (request: Request) => Promise<Response>;
type Case = { name: string; handler: Handler; method?: string; query?: string; body?: unknown; status: number; error?: string; code?: string };

const send = ({ handler, method = "POST", query = "", body }: Pick<Case, "handler" | "method" | "query" | "body">) => handler(new Request(
  `https://app.example.test/api?${query.includes("businessId=") ? "" : `businessId=${businessId}&`}${query}`,
  { method, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) },
));

const cases: Case[] = [
  { name: "a malformed businessId", handler: contacts.GET, method: "GET", query: "businessId=abc", status: 400, code: "invalid_request" },
  { name: "invalid JSON", handler: rules.POST, body: "{", status: 400, code: "invalid_json" },
  { name: "invalid JSON for the payout email", handler: affiliate.PATCH, method: "PATCH", body: "{", status: 400, code: "invalid_json" },
  { name: "an incomplete rule", handler: rules.POST, body: {}, status: 400, code: "invalid_request" },
  { name: "a missing rule", handler: rules.PATCH, method: "PATCH", body: { ruleId: absent, active: false }, status: 404 },
  { name: "a rule order for other rules", handler: rules.PATCH, method: "PATCH", body: { ruleIds: [absent] }, status: 409 },
  { name: "switching to a malformed id", handler: switchBusiness.POST, body: { businessId: "abc" }, status: 400, code: "invalid_request" },
  { name: "switching with an empty body", handler: switchBusiness.POST, body: "null", status: 400 },
  { name: "an empty business update", handler: business.PATCH, method: "PATCH", body: {}, status: 400 },
  { name: "an unknown time zone", handler: business.PATCH, method: "PATCH", body: { timezone: "Mars/Phobos" }, status: 400 },
  { name: "a body over a megabyte", handler: rules.POST, body: { title: "a", content: "x".repeat(1_100_000) }, status: 413, code: "request_too_large" },
  { name: "a new business without text fields", handler: business.POST, body: { name: 1, timezone: 2, businessType: 3 }, status: 400 },
  { name: "a service without a name", handler: catalog.POST, body: { name: "", durationMinutes: 60 }, status: 400, error: "name is invalid." },
  { name: "a service name in use", handler: catalog.POST, body: { name: "Tune-up", durationMinutes: 60 }, status: 409, error: "That already exists.", code: "conflict" },
  { name: "an invalid intake policy on the catalog", handler: catalog.PATCH, method: "PATCH", body: { intakePolicy: { serviceType: "orbit" } }, status: 400, code: "invalid_request" },
  { name: "an invalid intake policy on the agent", handler: agent.PATCH, method: "PATCH", body: { intakePolicy: { serviceType: "orbit" } }, status: 400, code: "invalid_request" },
  { name: "a snippet with the wrong types", handler: snippets.POST, body: { title: 5, content: "x" }, status: 400 },
  { name: "a snippet priority out of range", handler: snippets.POST, body: { title: "a", content: "x", priority: 9_999_999_999 }, status: 400 },
  { name: "a website on a private host", handler: knowledge.POST, body: { title: "t", sourceType: "website", sourceUrl: "http://localhost" }, status: 400, error: "Website URL must use a public hostname." },
  { name: "a website that isn't a URL", handler: knowledge.POST, body: { title: "t", sourceType: "website", sourceUrl: "http://exa mple" }, status: 400, error: "Enter a valid website URL." },
  { name: "a website without an address", handler: knowledge.POST, body: { title: "t", sourceType: "website" }, status: 400 },
  { name: "an upload with missing fields", handler: uploads.POST, body: {}, status: 400, code: "invalid_request" },
  { name: "finishing an unknown upload", handler: uploads.PUT, method: "PUT", get body() { return { businessId, objectId: absent, length: 1, contentType: "text/plain" }; }, status: 404 },
  { name: "downloading an unknown object", handler: uploads.GET, method: "GET", query: `objectId=${absent}`, status: 404 },
  { name: "an invitation without a token", handler: acceptInvitation.POST, body: {}, status: 400 },
  { name: "an unknown invitation", handler: acceptInvitation.POST, body: { token: "unknown" }, status: 410, code: "invitation_expired" },
  { name: "an expired invitation", handler: acceptInvitation.POST, body: { token: expiredToken }, status: 410, code: "invitation_expired" },
  { name: "inviting with an unknown role", handler: team.POST, body: { email: "a@example.invalid", role: "king" }, status: 400 },
  { name: "removing a malformed member id", handler: team.DELETE, method: "DELETE", body: { membershipId: "abc" }, status: 400, code: "invalid_request" },
  { name: "removing an unknown member", handler: team.DELETE, method: "DELETE", body: { membershipId: absent }, status: 404 },
  { name: "checkout status without a requestId", handler: checkout.GET, method: "GET", status: 400 },
  { name: "checkout status for a malformed requestId", handler: checkout.GET, method: "GET", query: "requestId=abc", status: 400 },
  { name: "checkout status for an unknown requestId", handler: checkout.GET, method: "GET", query: `requestId=${absent}`, status: 404 },
  { name: "an unknown checkout plan", handler: checkout.POST, body: { target: "platinum", billingInterval: "monthly" }, status: 400 },
  { name: "an invalid analytics range", handler: analytics.GET, method: "GET", query: "from=yesterday", status: 400 },
];

describe.skipIf(!testUrl)("requests the caller got wrong", () => {
  beforeAll(async () => {
    vi.stubEnv("LMC_PILOT_MODE", "false");
    vi.stubEnv("NEXT_PUBLIC_AFFILIATE_PROGRAM_ENABLED", "true");
    vi.stubEnv("POLAR_ACCESS_TOKEN", "test");
    vi.stubEnv("POLAR_ORGANIZATION_ID", "test");
    state.userId = userId;
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    await admin.db.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid`, emailVerified: true });
    businessId = (await createBusiness(createDomainContext(), { userId, name: "Error Co", timezone: "America/New_York", businessType: "hvac" })).businessId;
    const { invitationId } = await inviteMember(createDomainContext(), { userId, businessId, email: `${userId}@example.invalid`, role: "viewer" });
    await admin.db.update(businessInvitations).set({ tokenHash: createHash("sha256").update(expiredToken).digest("hex"), expiresAt: new Date(0) }).where(eq(businessInvitations.id, invitationId));
    expect((await send({ handler: catalog.POST, body: { name: "Tune-up", durationMinutes: 60 } })).status).toBe(201);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await getAppDatabase().pool.end();
    await getAuthDatabase().pool.end();
    await admin.db.update(users).set({ activeBusinessId: null }).where(eq(users.id, userId));
    if (businessId) {
      await admin.db.delete(outboxMessages).where(eq(outboxMessages.businessId, businessId));
      await admin.db.delete(businesses).where(eq(businesses.id, businessId));
    }
    await admin.db.delete(users).where(eq(users.id, userId));
    await admin.pool.end();
  });
  beforeEach(() => { state.report.mockReset(); });

  it.each(cases)("answers $status to $name", async (input) => {
    const response = await send(input);
    const payload = await response.json() as { error: string; code?: string };
    expect({ status: response.status, ...payload }).toMatchObject({ status: input.status, error: input.error ?? expect.any(String), ...(input.code ? { code: input.code } : {}) });
    expect(JSON.stringify(payload)).not.toMatch(/errorId|failed query|select |insert |constraint/i);
    expect(state.report).not.toHaveBeenCalled();
  });

  it("republishes what the receptionist reads when the business changes", async () => {
    const refreshes = async () => (await admin.db.select().from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), eq(outboxMessages.topic, "snapshot.refresh")))).length;
    const before = await refreshes();
    expect((await send({ handler: business.PATCH, method: "PATCH", body: { name: "Renamed Co", timezone: "America/Chicago" } })).status).toBe(200);
    expect(await refreshes()).toBe(before + 1);
  });

  it("never lowers a member's role when they accept another invitation", async () => {
    const token = randomUUID();
    const { invitationId } = await inviteMember(createDomainContext(), { userId, businessId, email: `${userId}@example.invalid`, role: "viewer" });
    await admin.db.update(businessInvitations).set({ tokenHash: createHash("sha256").update(token).digest("hex") }).where(eq(businessInvitations.id, invitationId));
    const response = await send({ handler: acceptInvitation.POST, body: { token } });
    expect(await response.json()).toMatchObject({ businessId, role: "business_owner" });
    const [member] = await admin.db.select({ role: businessMemberships.role }).from(businessMemberships).where(and(eq(businessMemberships.businessId, businessId), eq(businessMemberships.userId, userId)));
    expect(member!.role).toBe("business_owner");
  });

  it("doesn't start a checkout whose payment could never be recorded", async () => {
    const start = async () => { const response = await send({ handler: checkout.POST, body: { target: "pro", billingInterval: "monthly" } }); return { status: response.status, body: await response.json() }; };
    vi.stubEnv("LMC_PILOT_MODE", "true");
    try { expect(await start()).toMatchObject({ status: 409, body: { code: "checkout_unavailable" } }); } finally { vi.stubEnv("LMC_PILOT_MODE", "false"); }
    vi.stubEnv("POLAR_ACCESS_TOKEN", "");
    try { expect(await start()).toMatchObject({ status: 409 }); } finally { vi.stubEnv("POLAR_ACCESS_TOKEN", "test"); }
    expect(await admin.db.select().from(outboxMessages).where(and(eq(outboxMessages.businessId, businessId), eq(outboxMessages.topic, "billing.createCheckout")))).toHaveLength(0);
  });
});
