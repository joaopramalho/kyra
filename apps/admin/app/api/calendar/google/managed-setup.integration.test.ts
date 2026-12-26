import type * as AuthModule from "@/lib/auth";
import type * as Providers from "@lobbystack/providers";
import { createHash, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ userId: "", report: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...await original<typeof AuthModule>(),
  getSession: async () => ({ user: { id: state.userId, email: `${state.userId}@example.invalid`, name: "Owner" }, session: { id: "session", userId: state.userId, expiresAt: new Date(Date.now() + 60_000) } }),
}));
vi.mock("@/lib/error-reporting", () => ({ reportServerError: state.report }));
vi.mock("@/lib/google-calendar-oauth-limit", () => ({ enforceCalendarOAuthRateLimits: async () => ({ allowed: true }) }));
vi.mock("@/lib/google-calendar-oauth-store", () => ({ storeCalendarOAuthState: async () => undefined, consumeCalendarOAuthState: async () => true }));
vi.mock("@lobbystack/providers", async (original) => ({
  ...await original<typeof Providers>(),
  GoogleCalendarProvider: class {
    buildAuthorizationUrl(input: { state: string }) { return `https://accounts.google.test/auth?state=${encodeURIComponent(input.state)}`; }
    async exchangeCode() { return { accessToken: "access", refreshToken: "refresh", expiresIn: 3600 }; }
    async getAccount() { return { id: "owner@gmail.test", email: "owner@gmail.test" }; }
    async listCalendars() { return [{ id: "primary", summary: "Jobs", primary: true, accessRole: "owner" }]; }
    async getBusyBlocks() { return []; }
  },
}));

import { businesses, createDatabaseClient, outboxMessages, platformAdminAuditEvents, platformAdminOperations, users } from "@lobbystack/db";
import { acceptInvitation, inviteManagedLmcOwner, provisionManagedLmcClient, readManagedClientReadiness } from "@lobbystack/domain";
import { getAppDatabase, getWorkerDatabase } from "@/lib/api-helpers";
import { GET as readSetup, PATCH as chooseCalendar } from "../../lmc/setup/calendar/route";
import { GET as callback } from "./callback/route";
import { GET as start } from "./start/route";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) {
  throw new Error("Calendar setup integration tests require an isolated local test database.");
}

const operator = randomUUID();
const owner = randomUUID();
const otherOwner = randomUUID();
const people = [operator, owner, otherOwner];
const created: string[] = [];
let admin: ReturnType<typeof createDatabaseClient>;

const startFor = (businessId: string) => start(new Request(`https://app.example.test/api/calendar/google/start?businessId=${businessId}`));

/** Creates a client and accepts its invitation, the way an operator and an owner do. */
async function invitedClient(ownerId: string): Promise<string> {
  const context = { db: getAppDatabase().db };
  const ownerEmail = `${ownerId}@example.invalid`;
  const { tenantId } = await provisionManagedLmcClient(context, { actorUserId: operator, idempotencyKey: `create-${ownerId}`, requestId: randomUUID(), draft: {
    name: "Setup Co", slug: `setup-${ownerId.slice(0, 8)}`, timezone: "America/Los_Angeles", businessType: "Appliance repair", ownerEmail, hours: [{ dayOfWeek: 1, openMinutes: 480, closeMinutes: 1020 }],
    settings: { ownerEmail, fromEmail: "team@example.invalid", physicalAddress: "200 N Spring St, Los Angeles", serviceAreaZips: ["90012"], serviceAreaCities: [], services: [{ slug: "repair", name: "Repair", durationMinutes: 60, aliases: [] }], emergencyKeywords: ["gas smell"], emergencyText: "Leave the building now and call 911.", priceInformation: "", tone: "professional", confidenceThreshold: 0.8, tools: ["availability", "book"], followups: { enabled: false, maxTouches: 0, delaysHours: [], dailyCap: 0 } },
  } });
  created.push(tenantId);
  const { invitationId } = await inviteManagedLmcOwner(context, { actorUserId: operator, tenantId, idempotencyKey: `invite-${ownerId}`, requestId: randomUUID(), appBaseUrl: "https://app.example.test" });
  const [message] = await admin.db.select({ payload: outboxMessages.payload }).from(outboxMessages).where(and(eq(outboxMessages.businessId, tenantId), eq(outboxMessages.aggregateId, invitationId)));
  await acceptInvitation(context, { userId: ownerId, tokenHash: createHash("sha256").update((message!.payload as { token: string }).token).digest("hex"), verifiedEmail: ownerEmail });
  return tenantId;
}

describe.skipIf(!testUrl)("connecting the calendar of a client that was never activated", () => {
  beforeAll(async () => {
    vi.stubEnv("LMC_PILOT_MODE", "true");
    vi.stubEnv("APP_BASE_URL", "https://app.example.test");
    vi.stubEnv("GOOGLE_CLIENT_ID", "client");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
    vi.stubEnv("GOOGLE_REDIRECT_URI", "https://app.example.test/api/calendar/google/callback");
    vi.stubEnv("BETTER_AUTH_SECRET", "calendar-setup-test-secret-0123456789");
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    for (const id of people) await admin.db.insert(users).values({ id, email: `${id}@example.invalid`, normalizedEmail: `${id}@example.invalid`, emailVerified: true, ...(id === operator ? { platformRole: "platform_admin" as const, twoFactorEnabled: true } : {}) });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await admin.db.delete(platformAdminOperations).where(eq(platformAdminOperations.actorUserId, operator));
    await admin.db.delete(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, operator));
    for (const id of people) await admin.db.update(users).set({ activeBusinessId: null }).where(eq(users.id, id));
    for (const id of created) await admin.db.delete(businesses).where(eq(businesses.id, id));
    for (const id of people) await admin.db.delete(users).where(eq(users.id, id));
    await getAppDatabase().pool.end();
    await getWorkerDatabase().pool.end();
    await admin.pool.end();
  });

  it("takes the invited owner through Google and a calendar, until the client can be activated", async () => {
    const tenantId = await invitedClient(owner);
    const otherTenantId = await invitedClient(otherOwner);
    state.userId = owner;

    const started = await startFor(tenantId);
    expect(started.status).toBe(200);
    const oauthState = new URL((await started.json() as { url: string }).url).searchParams.get("state")!;

    // The same permission doesn't reach another client that is also being set up.
    expect((await startFor(otherTenantId)).status).toBe(404);

    const returned = await callback(new Request(`https://app.example.test/api/calendar/google/callback?code=code&state=${encodeURIComponent(oauthState)}`));
    expect(returned.headers.get("location")).toContain("status=success");

    const setup = await (await readSetup(new Request("https://app.example.test/api/lmc/setup/calendar"))).json() as { connection: { id: string }; calendars: Array<{ id: string }> };
    expect(setup.calendars).toMatchObject([{ id: "primary" }]);
    const chosen = await chooseCalendar(new Request("https://app.example.test/api/lmc/setup/calendar", { method: "PATCH", body: JSON.stringify({ connectionId: setup.connection.id, calendarId: "primary" }) }));
    expect(chosen.status).toBe(200);

    const readiness = await readManagedClientReadiness({ db: getAppDatabase().db }, { actorUserId: operator, tenantId, environment: { senderEmail: "team@example.invalid", emailProviderReady: true } });
    expect(readiness.checks).toMatchObject({ verifiedOwner: true, calendarAuthorized: true, calendarSelected: true });
    expect(state.report).not.toHaveBeenCalled();
  });
});
