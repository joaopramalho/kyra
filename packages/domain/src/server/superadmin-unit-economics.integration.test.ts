import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { billingTransactions, businesses, commercialCustomers, commercialPayments, createDatabaseClient, platformAdminAuditEvents, unitEconomicsEvents, unitEconomicsRollups, users, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { readManagedClientUnitEconomics, reconcileManagedProviderCost } from "./superadmin-unit-economics";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Unit economics integration tests require an isolated local test database.");
}
const client = testUrl ? createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl }) : undefined;
afterAll(async () => { await client?.pool.end(); });

async function rollbackTest(run: (tx: DatabaseTransaction) => Promise<void>) {
  const rollback = new Error("rollback integration fixture");
  try { await client!.db.transaction(async (tx) => { await run(tx); throw rollback; }); }
  catch (error) { if (error !== rollback) throw error; }
}

describe.skipIf(!testUrl)("superadmin unit economics against isolated PostgreSQL", () => {
  it("reports revenue, refunds and recorded provider costs while withholding incomplete cost totals and contribution", async () => {
    await rollbackTest(async (tx) => {
      const actorUserId = randomUUID(); const tenantId = randomUUID();
      const email = `${actorUserId}@example.invalid`;
      await tx.insert(users).values({ id: actorUserId, email, normalizedEmail: email, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
      await tx.insert(businesses).values({ id: tenantId, slug: tenantId, name: "Economics fixture", timezone: "UTC", businessType: "test" });
      const month = new Date("2026-10-15T12:00:00.000Z");
      await tx.insert(billingTransactions).values([
        { businessId: tenantId, kind: "order", sourceId: randomUUID(), status: "paid", amountCents: 10_000, currency: "usd", subscriptionId: "subscription-1", occurredAt: month },
        { businessId: tenantId, kind: "order", sourceId: randomUUID(), status: "completed", amountCents: 2_000, currency: "usd", revenueCategory: "setup_fee", discountCents: 500, revenueClassificationSource: "operator", occurredAt: month },
        { businessId: tenantId, kind: "refund", sourceId: randomUUID(), status: "refunded", amountCents: -1_000, currency: "usd", occurredAt: month },
      ]);
      await tx.insert(unitEconomicsEvents).values([
        { businessId: tenantId, monthKey: "2026-10", occurredAt: month, eventKey: randomUUID(), eventKind: "voice_provider", channel: "voice", provider: "twilio", costUsd: 0.25, costBasis: "actual", quantity: 4, quantityUnit: "minutes", pricingSource: "fixture" },
        { businessId: tenantId, monthKey: "2026-10", occurredAt: month, eventKey: randomUUID(), eventKind: "voice_ai", channel: "voice", provider: "openai", costUsd: 0.1, costBasis: "estimated", quantity: 100, quantityUnit: "tokens", tokenUsage: { input: 60, output: 40 }, pricingSource: "fixture" },
      ]);
      await tx.insert(unitEconomicsRollups).values({ businessId: tenantId, monthKey: "2026-10", sharedInfraCostUsd: 2, infraCostUsd: 2, costAssumptions: { source: "fixture", monthlyComponentsUsd: { hosting: 20 }, allocationTenantCount: 10, pricingSnapshotAt: month.toISOString() } });
      const context = { db: tx as unknown as Database, now: () => new Date("2026-11-20T00:00:00.000Z") };
      const first = await readManagedClientUnitEconomics(context, { actorUserId, tenantId, months: 2 });
      const october = first.months.find((entry) => entry.monthKey === "2026-10")!;
      expect(october.recurringRevenueCents).toBe(10_000);
      expect(october.setupFeeRevenueCents).toBe(2_000);
      expect(october.oneTimeRevenueCents).toBe(0);
      expect(october.discountsCents).toBe(500);
      expect(october.refundCents).toBe(1_000);
      expect(october.actualProviderCostUsd).toBeCloseTo(0.25);
      expect(october.estimatedAiCostUsd).toBeCloseTo(0.1);
      expect(october.estimatedSharedInfraCostUsd).toBe(2);
      expect(october.directContributionUsd).toBeNull();
      expect(october.estimatedOperatingContributionUsd).toBeCloseTo(107.65);

      const [missingEvent] = await tx.insert(unitEconomicsEvents).values({ businessId: tenantId, monthKey: "2026-10", occurredAt: month, eventKey: randomUUID(), eventKind: "dashboard_ai", channel: "dashboard", provider: "openai", costUsd: null, quantity: 25, quantityUnit: "tokens" }).returning({ id: unitEconomicsEvents.id });
      const second = await readManagedClientUnitEconomics(context, { actorUserId, tenantId, months: 2 });
      const incomplete = second.months.find((entry) => entry.monthKey === "2026-10")!;
      expect(incomplete.costCompleteness).toBe("partial");
      expect(incomplete.missingCostEventCount).toBe(1);
      expect(incomplete.providerCostUsd).toBeNull();
      expect(incomplete.estimatedAiCostUsd).toBeNull();
      expect(incomplete.providerUsage.find((item) => item.provider === "openai")?.costUsd).toBeNull();
      expect(incomplete.directContributionUsd).toBeNull();
      expect(incomplete.estimatedOperatingContributionUsd).toBeNull();
      await reconcileManagedProviderCost(context, { actorUserId, tenantId, eventId: missingEvent!.id, costUsd: 0.02, basis: "estimated", pricingSource: "Published OpenAI input-token rate, reconciled from stored token usage", pricingVersion: "test-rate-v1", effectiveDate: "2026-10-01", requestId: randomUUID() });
      const reconciled = await readManagedClientUnitEconomics(context, { actorUserId, tenantId, months: 2 });
      const reconciledMonth = reconciled.months.find((entry) => entry.monthKey === "2026-10")!;
      expect(reconciledMonth.costCompleteness).toBe("complete_for_recorded_events");
      expect(reconciledMonth.estimatedProviderCostUsd).toBeCloseTo(0.12);
      expect(reconciledMonth.missingCostEventCount).toBe(0);
      expect(reconciledMonth.estimatedOperatingContributionUsd).toBeCloseTo(107.63);
      const [stripe] = await tx.insert(commercialCustomers).values({ name: "Stripe fixture", tenantId }).returning({ id: commercialCustomers.id });
      await tx.insert(commercialPayments).values([
        { customerId: stripe!.id, stripeObjectId: `in_${randomUUID()}`, kind: "invoice", status: "paid", amountCents: 50_000, occurredAt: month },
        { customerId: stripe!.id, stripeObjectId: `ch_${randomUUID()}`, kind: "refund", status: "partially_refunded", amountCents: 2_000, occurredAt: month },
      ]);
      const stripeMonth = (await readManagedClientUnitEconomics(context, { actorUserId, tenantId, months: 2 })).months.find((entry) => entry.monthKey === "2026-10")!;
      expect(stripeMonth.collectedRevenueCents).toBe(62_000);
      expect(stripeMonth.unclassifiedRevenueCents).toBe(50_000);
      expect(stripeMonth.refundCents).toBe(3_000);
      expect(stripeMonth.estimatedOperatingContributionUsd).toBeNull();
      const audit = await tx.select().from(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.targetId, missingEvent!.id));
      expect(audit.map((entry) => entry.action)).toContain("managed_client.provider_cost_reconciled");
      await expect(readManagedClientUnitEconomics(context, { actorUserId: randomUUID(), tenantId, months: 1 })).rejects.toThrow();
      const [tenant] = await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, tenantId));
      expect(tenant?.id).toBe(tenantId);
    });
  });
});
