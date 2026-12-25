import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { businesses, commercialCustomers, commercialOffers, createDatabaseClient, users } from "@lobbystack/db";
import { getAppDatabase } from "@/lib/api-helpers";

const userId = randomUUID();
vi.mock("@/lib/superadmin", () => ({ requireSuperAdminSession: async () => ({ user: { id: userId } }) }));

import { POST as createOffer } from "../../../offers/route";
import { GET as listCustomers } from "../../route";
import { POST } from "./route";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) throw new Error("Use an isolated local test database.");

// On the real roles: the policies on businesses show one client at a time.
describe.skipIf(!testUrl)("linking a payment to a client by hand", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  const tenants: string[] = [], customers: string[] = [];
  beforeAll(async () => {
    for (const [name, value] of Object.entries({ STRIPE_BILLING_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_WEBHOOK_SECRET: "whsec_example", APP_BASE_URL: "https://app.example.test" })) vi.stubEnv(name, value);
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    await admin.db.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid`, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await admin.db.delete(commercialCustomers).where(inArray(commercialCustomers.id, customers));
    await admin.db.delete(businesses).where(inArray(businesses.id, tenants));
    await admin.db.delete(users).where(eq(users.id, userId));
    await admin.pool.end();
    await getAppDatabase().pool.end();
  });
  async function tenant() {
    const id = randomUUID();
    tenants.push(id);
    await admin.db.insert(businesses).values({ id, slug: id, name: "Sunny Air", timezone: "UTC", businessType: "HVAC", status: "draft" });
    return id;
  }
  async function paid() {
    const [row] = await admin.db.insert(commercialCustomers).values({ name: "Buyer", onboardingStatus: "paid_awaiting_onboarding" }).returning();
    customers.push(row!.id);
    return row!.id;
  }
  const post = (body: unknown) => new Request("https://app.example.test/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const link = (customerId: string, tenantId: string) => POST(post({ tenantId }), { params: Promise.resolve({ customerId }) });

  it("links once, and refuses a second payment, another client or a client that isn't there", async () => {
    const customerId = await paid(), tenantId = await tenant();
    const page = await (await listCustomers(new Request("https://app.example.test/api"))).json() as { customers: unknown[]; tenants: unknown[] };
    expect(page.tenants).toContainEqual({ id: tenantId, name: "Sunny Air" });
    expect(page.customers).toContainEqual(expect.objectContaining({ id: customerId, onboardingStatus: "paid_awaiting_onboarding" }));
    const linked = await link(customerId, tenantId);
    expect(await linked.json()).toEqual({ customerId, tenantId, onboardingStatus: "onboarded" });
    expect((await link(await paid(), tenantId)).ok).toBe(false);
    expect((await link(customerId, await tenant())).ok).toBe(false);
    const unlinked = await paid();
    expect((await link(unlinked, randomUUID())).ok).toBe(false);
    expect((await link(unlinked, "not-a-client")).status).toBe(400);
    const [kept] = await admin.db.select({ tenantId: commercialCustomers.tenantId }).from(commercialCustomers).where(eq(commercialCustomers.id, unlinked));
    expect(kept).toEqual({ tenantId: null });
  });

  it("creates an offer for a client chosen up front", async () => {
    const tenantId = await tenant();
    const response = await createOffer(post({ customerName: "Buyer", planName: "Pilot", monthlyAmountCents: 40_000, setupAmountCents: 0, discountAmountCents: 0, tenantId }));
    const offer = await response.json() as { id: string; customerId: string };
    expect(response.status, JSON.stringify(offer)).toBe(201);
    customers.push(offer.customerId);
    const [stored] = await admin.db.select({ tenantId: commercialCustomers.tenantId }).from(commercialOffers).innerJoin(commercialCustomers, eq(commercialCustomers.id, commercialOffers.customerId)).where(eq(commercialOffers.id, offer.id));
    expect(stored).toEqual({ tenantId });
  });
});
