import { createHmac, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { provisionManagedLmcClient, updateManagedLmcDraft } from "@lobbystack/domain";
import { affiliateProfiles, billingAccounts, businesses, commercialCommissions, commercialCustomers, commercialOffers, commercialPayments, commercialSubscriptions, createDatabaseClient, platformAdminOperations, stripeWebhookEvents, users } from "@lobbystack/db";
import { StripeBillingProvider } from "@lobbystack/providers";
import { getAppDatabase } from "@/lib/api-helpers";
import { tradeTemplate } from "@/lib/client-template";
import { POST } from "./route";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) throw new Error("Use an isolated local test database.");

const secret = "whsec_example";
const userId = randomUUID();
const events: string[] = [];
const customers: string[] = [];
const tenants: string[] = [];
let admin: ReturnType<typeof createDatabaseClient>;
let affiliateProfileId = "";
const second = Math.floor(Date.now() / 1000);

async function send(type: string, object: Record<string, unknown>, created = second) {
  const id = `evt_${randomUUID()}`;
  events.push(id);
  const body = JSON.stringify({ id, type, created, livemode: false, data: { object } });
  const signature = createHmac("sha256", secret).update(`${second}.${body}`).digest("hex");
  const response = await POST(new Request("https://app.example.test/api/webhooks/stripe", { method: "POST", body, headers: { "stripe-signature": `t=${second},v1=${signature}` } }));
  const [event] = await admin.db.select({ status: stripeWebhookEvents.status, payload: stripeWebhookEvents.payload }).from(stripeWebhookEvents).where(eq(stripeWebhookEvents.stripeEventId, id));
  return { http: response.status, event: (event?.payload as { ignored?: boolean } | undefined)?.ignored ? "ignored" : event?.status };
}

/** A customer with an offer, and Stripe objects shaped like the current API version. */
async function customer() {
  const key = randomUUID();
  const stripeCustomer = `cus_${key}`;
  const [row] = await admin.db.insert(commercialCustomers).values({ name: "Buyer", email: `${key}@example.invalid`, stripeCustomerId: stripeCustomer, affiliateProfileId, commissionRateBps: 2500 }).returning();
  customers.push(row!.id);
  const [offer] = await admin.db.insert(commercialOffers).values({ customerId: row!.id, tokenHash: randomUUID(), planName: "Pilot", monthlyAmountCents: 40_000 }).returning();
  const metadata = { customer_id: row!.id, offer_id: offer!.id };
  const subscription = { id: `sub_${key}`, customer: stripeCustomer, metadata, items: { data: [{ current_period_start: second, current_period_end: second + 2_592_000, price: { unit_amount: 40_000, currency: "usd" } }] } };
  const invoice = { id: `in_${key}`, customer: stripeCustomer, currency: "usd", amount_paid: 40_000, parent: { subscription_details: { subscription: subscription.id, metadata } }, lines: { data: [{ amount: 40_000, parent: { type: "subscription_item_details" } }] } };
  const charge = { id: `ch_${key}`, customer: stripeCustomer, payment_intent: `pi_${key}`, amount: 40_000, currency: "usd" };
  vi.spyOn(StripeBillingProvider.prototype, "retrieveInvoicePaymentIntentId").mockResolvedValue(charge.payment_intent);
  vi.spyOn(StripeBillingProvider.prototype, "retrieveCharge").mockResolvedValue({ id: charge.id, customer: stripeCustomer, paymentIntentId: charge.payment_intent });
  const commission = async () => (await admin.db.select({ status: commercialCommissions.status }).from(commercialCommissions).where(eq(commercialCommissions.customerId, row!.id))).map(({ status }) => status);
  const stored = async () => (await admin.db.select().from(commercialSubscriptions).where(eq(commercialSubscriptions.customerId, row!.id)))[0];
  return { id: row!.id, offerId: offer!.id, stripeCustomer, subscription, invoice, charge, commission, stored };
}

describe.skipIf(!testUrl)("Stripe events in the current payload shape", () => {
  beforeAll(async () => {
    for (const [name, value] of Object.entries({ STRIPE_BILLING_ENABLED: "true", STRIPE_SECRET_KEY: "sk_test_example", STRIPE_WEBHOOK_SECRET: secret, APP_BASE_URL: "https://app.example.test" })) vi.stubEnv(name, value);
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    await admin.db.insert(users).values({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid`, platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true });
    affiliateProfileId = (await admin.db.insert(affiliateProfiles).values({ userId, referralCode: `r-${userId}`, status: "active", commissionRateBps: 2500 }).returning())[0]!.id;
  });
  beforeEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await admin.db.delete(commercialCustomers).where(inArray(commercialCustomers.id, customers));
    await admin.db.delete(platformAdminOperations).where(eq(platformAdminOperations.actorUserId, userId));
    if (tenants.length) await admin.db.delete(businesses).where(inArray(businesses.id, tenants));
    await admin.db.delete(stripeWebhookEvents).where(inArray(stripeWebhookEvents.stripeEventId, events));
    await admin.db.delete(users).where(eq(users.id, userId));
    await admin.pool.end();
    await getAppDatabase().pool.end();
  });

  it("voids the commission when the payment is refunded", async () => {
    const buyer = await customer();
    await send("customer.subscription.created", { ...buyer.subscription, status: "active" });
    expect(await send("invoice.paid", buyer.invoice)).toEqual({ http: 200, event: "processed" });
    const [payment] = await admin.db.select().from(commercialPayments).where(eq(commercialPayments.stripeObjectId, buyer.invoice.id));
    expect(payment).toMatchObject({ stripePaymentIntentId: buyer.charge.payment_intent, offerId: buyer.offerId });
    expect(await buyer.commission()).toEqual(["pending"]);
    expect(await send("charge.refunded", { ...buyer.charge, amount_refunded: 40_000, refunded: true })).toEqual({ http: 200, event: "processed" });
    expect(await buyer.commission()).toEqual(["voided"]);
  });

  it("holds the commission while the payment is disputed", async () => {
    const buyer = await customer();
    await send("invoice.paid", buyer.invoice);
    expect(await send("charge.dispute.created", { id: `dp_${randomUUID()}`, charge: buyer.charge.id, payment_intent: buyer.charge.payment_intent, amount: 40_000, currency: "usd", status: "needs_response" })).toEqual({ http: 200, event: "processed" });
    expect(await buyer.commission()).toEqual(["disputed"]);
  });

  it.each([["incomplete", "active"], ["active", "incomplete"]])("asks Stripe which state is current when %s and %s arrive in one second", async (first, next) => {
    const buyer = await customer();
    const retrieve = vi.spyOn(StripeBillingProvider.prototype, "retrieveSubscription").mockResolvedValue({ ...buyer.subscription, status: "active" } as never);
    await send("customer.subscription.created", { ...buyer.subscription, status: first });
    expect(retrieve).not.toHaveBeenCalled();
    expect((await send("customer.subscription.updated", { ...buyer.subscription, status: next })).http).toBe(200);
    expect(await buyer.stored()).toMatchObject({ status: "active", currentPeriodEnd: new Date((second + 2_592_000) * 1000) });
    // An older event still can't undo it.
    await send("customer.subscription.updated", { ...buyer.subscription, status: "incomplete" }, second - 5);
    expect(await buyer.stored()).toMatchObject({ status: "active" });
  });

  it("keeps a cancellation that lands while an older event is being read back", async () => {
    const buyer = await customer();
    await send("customer.subscription.created", { ...buyer.subscription, status: "active" });
    vi.spyOn(StripeBillingProvider.prototype, "retrieveSubscription").mockImplementation(async () => {
      await send("customer.subscription.deleted", { ...buyer.subscription, status: "canceled" }, second + 1);
      return { ...buyer.subscription, status: "active" } as never;
    });
    await send("customer.subscription.updated", { ...buyer.subscription, status: "active" });
    expect(await buyer.stored()).toMatchObject({ status: "canceled" });
  });

  it("keeps retrying one of our invoices in the older payload format", async () => {
    vi.spyOn(StripeBillingProvider.prototype, "retrieveInvoicePaymentIntentId").mockResolvedValue(null);
    expect(await send("invoice.paid", { id: `in_${randomUUID()}`, customer: `cus_${randomUUID()}`, amount_paid: 100, currency: "usd", subscription_details: { metadata: { customer_id: randomUUID(), offer_id: randomUUID() } } })).toEqual({ http: 500, event: "failed" });
  });

  describe("a buyer who is also a client's owner", () => {
    const draftFor = (ownerEmail: string) => {
      const template = tradeTemplate("hvac");
      return { ...template, name: "Sunny Air", slug: `sunny-${randomUUID()}`.replace(/-(?=\d)/g, "-a"), ownerEmail, settings: { ...template.settings, ownerEmail, fromEmail: "desk@example.invalid", physicalAddress: "1 Main St, Miami, FL", serviceAreaZips: ["33101"], serviceAreaCities: ["Miami"] } };
    };
    async function client(ownerEmail: string) {
      const { tenantId } = await provisionManagedLmcClient({ db: getAppDatabase().db }, { actorUserId: userId, idempotencyKey: randomUUID(), requestId: randomUUID(), draft: draftFor(ownerEmail) });
      tenants.push(tenantId);
      return tenantId;
    }
    async function buyer() {
      const email = `Owner-${randomUUID()}@Example.invalid`;
      const [row] = await admin.db.insert(commercialCustomers).values({ name: "Buyer", email }).returning();
      customers.push(row!.id);
      const [offer] = await admin.db.insert(commercialOffers).values({ customerId: row!.id, tokenHash: randomUUID(), planName: "Pilot", monthlyAmountCents: 40_000, status: "checkout_pending" }).returning();
      const pay = () => send("checkout.session.completed", { id: `cs_${row!.id}`, customer: `cus_${row!.id}`, subscription: `sub_${row!.id}`, currency: "usd", payment_status: "paid", metadata: { customer_id: row!.id, offer_id: offer!.id } });
      const link = async () => (await admin.db.select({ tenantId: commercialCustomers.tenantId, status: commercialCustomers.onboardingStatus }).from(commercialCustomers).where(eq(commercialCustomers.id, row!.id)))[0];
      return { id: row!.id, email: email.toLowerCase(), pay, link };
    }
    const processed = { http: 200, event: "processed" };

    it("is linked when they pay after the client was created", async () => {
      const { email, pay, link } = await buyer();
      const tenantId = await client(email);
      expect(await link()).toEqual({ tenantId: null, status: "awaiting_payment" });
      expect(await pay()).toEqual(processed);
      expect(await link()).toEqual({ tenantId, status: "onboarded" });
    });

    it("is linked when the client is created, or gets the right owner, after they paid", async () => {
      const first = await buyer();
      expect(await first.pay()).toEqual(processed);
      expect(await first.link()).toEqual({ tenantId: null, status: "paid_awaiting_onboarding" });
      const created = await client(first.email);
      expect(await first.link()).toEqual({ tenantId: created, status: "onboarded" });

      const second = await buyer();
      await second.pay();
      const tenantId = await client(`${randomUUID()}@example.invalid`);
      expect((await second.link())?.tenantId).toBeNull();
      await updateManagedLmcDraft({ db: getAppDatabase().db }, { actorUserId: userId, tenantId, expectedRevision: 1, requestId: randomUUID(), draft: draftFor(second.email) });
      expect(await second.link()).toEqual({ tenantId, status: "onboarded" });
    });

    it("is finished when the offer already named the client, whatever email they used", async () => {
      const { pay, link, id } = await buyer();
      const tenantId = await client(`${randomUUID()}@example.invalid`);
      await admin.db.update(commercialCustomers).set({ tenantId }).where(eq(commercialCustomers.id, id));
      expect(await pay()).toEqual(processed);
      expect(await link()).toEqual({ tenantId, status: "onboarded" });
    });

    it("is left for the operator when it could be either of two clients", async () => {
      const { email, pay, link } = await buyer();
      await client(email);
      await client(email);
      expect(await pay()).toEqual(processed);
      expect(await link()).toEqual({ tenantId: null, status: "paid_awaiting_onboarding" });
      // A third one saved later is no clearer.
      await client(email);
      expect(await link()).toEqual({ tenantId: null, status: "paid_awaiting_onboarding" });
    });

    it("is left for the operator while the previous provider can still charge them", async () => {
      const { email, pay, link } = await buyer();
      const tenantId = await client(email);
      const polar = { source: "polar", billingKey: `polar:${tenantId}`, subscriptionId: `polar_${tenantId}`, subscriptionState: "active" };
      await admin.db.insert(billingAccounts).values({ businessId: tenantId, ...polar }).onConflictDoUpdate({ target: billingAccounts.businessId, set: polar });
      expect(await pay()).toEqual(processed);
      expect(await link()).toEqual({ tenantId: null, status: "paid_awaiting_onboarding" });
    });
  });

  it("sets aside events that have nothing to do with our offers, and still fails on a broken one of ours", async () => {
    const foreign = `cus_${randomUUID()}`;
    vi.spyOn(StripeBillingProvider.prototype, "retrieveInvoicePaymentIntentId").mockResolvedValue(null);
    expect(await send("customer.subscription.updated", { id: `sub_${randomUUID()}`, status: "active", metadata: {}, customer: foreign })).toEqual({ http: 200, event: "ignored" });
    expect(await send("invoice.paid", { id: `in_${randomUUID()}`, customer: foreign, amount_paid: 100, currency: "usd" })).toEqual({ http: 200, event: "ignored" });
    expect(await send("checkout.session.completed", { id: `cs_${randomUUID()}`, customer: foreign, payment_status: "paid", metadata: {} })).toEqual({ http: 200, event: "ignored" });
    expect(await send("invoice.paid", { id: `in_${randomUUID()}`, customer: foreign, amount_paid: 100, currency: "usd", parent: { subscription_details: { metadata: { customer_id: randomUUID(), offer_id: randomUUID() } } } })).toEqual({ http: 500, event: "failed" });
  });
});
