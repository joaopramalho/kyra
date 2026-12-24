import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { affiliateProfiles, commercialCommissions, commercialCustomers, commercialOffers, commercialPayments, commercialSubscriptions, createDatabaseClient, stripeWebhookEvents, users, withBusinessTransaction, type Database } from "@lobbystack/db";
import { StripeBillingProvider } from "@lobbystack/providers";
import { POST as stripeWebhook } from "../../app/api/webhooks/stripe/route";
import { checkoutDigest, claimCheckoutAttempt, continueCheckoutAttempt, type CheckoutOffer } from "./commercial-checkout-attempt";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) {
  throw new Error("Checkout integration tests require an isolated local test database.");
}
const client = testUrl ? createDatabaseClient("lobbystack_app") : undefined;
const customers: string[] = [];
const config = { secretKey: "sk_test_example", webhookSecret: "whsec_example", appBaseUrl: "https://app.example.test" };
const contact = { email: "buyer@example.invalid", stripeCustomerId: null };
const now = new Date();
const stripeResponse = { id: "cs_test_idempotent", url: "https://checkout.stripe.com/example" };

afterEach(async () => {
  if (!client) return;
  await withBusinessTransaction(client.db, { actorType: "system" }, async (tx) => {
    for (const id of customers.splice(0)) await tx.delete(commercialCustomers).where(eq(commercialCustomers.id, id));
  });
});
afterAll(async () => { await client?.pool.end(); });

async function fixture(expiresAt?: Date, pricing = { monthlyAmountCents: 50_000, setupAmountCents: 20_000, discountAmountCents: 10_000 }) {
  return await withBusinessTransaction(client!.db, { actorType: "system" }, async (tx) => {
    const [customer] = await tx.insert(commercialCustomers).values({ name: "Buyer", email: contact.email }).returning();
    customers.push(customer!.id);
    const [offer] = await tx.insert(commercialOffers).values({ customerId: customer!.id, tokenHash: checkoutDigest(randomUUID()),
      planName: "Pilot", ...pricing,
      expiresAt: expiresAt ?? null,
    }).returning();
    return offer!;
  });
}

async function claim(offerId: string, at = now, db = client!.db) {
  return await withBusinessTransaction(db, { actorType: "system" }, async (tx) => {
    const [offer] = await tx.select().from(commercialOffers).where(eq(commercialOffers.id, offerId)).for("update").limit(1);
    return await claimCheckoutAttempt(tx, offer!, contact, config, at);
  });
}

function provider() {
  return { createCheckout: vi.fn().mockResolvedValue(stripeResponse), retrieveCheckoutSession: vi.fn(), findCheckoutSession: vi.fn() };
}

function complete(offer: CheckoutOffer, stripe: ReturnType<typeof provider>, at = now, db: Database = client!.db) {
  return continueCheckoutAttempt({
    db, offer, provider: stripe, config, now: at, cancelPath: "/checkout/example?canceled=1",
    replace: (tx, locked, time) => claimCheckoutAttempt(tx, locked, contact, config, time),
  });
}

describe.skipIf(!testUrl)("durable commercial checkout", () => {
  beforeEach(() => { vi.spyOn(StripeBillingProvider.prototype, "retrieveInvoicePaymentIntentId").mockResolvedValue(null); });
  it("reuses identical Stripe inputs across three timeouts and concurrent retries", async () => {
    expect((await client!.pool.query("select current_user")).rows[0].current_user).toBe("lobbystack_app");
    const offer = await fixture();
    const stripe = provider();
    for (let i = 0; i < 3; i++) {
      stripe.createCheckout.mockRejectedValueOnce(new Error("simulated provider timeout"));
      const at = new Date(now.getTime() + i * 1000);
      await expect(complete(await claim(offer.id, at), stripe, at)).rejects.toThrow("simulated provider timeout");
    }
    const attempts = await Promise.all([claim(offer.id), claim(offer.id)]);
    const results = await Promise.all(attempts.map((attempt) => complete(attempt, stripe)));
    expect(results).toEqual(Array.from({ length: 2 }, () => ({ status: "checkout", checkoutUrl: stripeResponse.url })));
    expect(stripe.createCheckout).toHaveBeenCalledTimes(5);
    for (const [parameters] of stripe.createCheckout.mock.calls) expect(parameters).toEqual(stripe.createCheckout.mock.calls[0]![0]);
  });

  it("recovers the same Stripe session after the database connection closes during persistence", async () => {
    const offer = await fixture();
    const interrupted = createDatabaseClient("lobbystack_system");
    const stripe = provider();
    const response = { ...stripeResponse, id: "cs_test_persistence" };
    stripe.createCheckout.mockImplementationOnce(async () => { await interrupted.pool.end(); return response; });
    await expect(complete(await claim(offer.id, now, interrupted.db), stripe, now, interrupted.db)).rejects.toThrow();
    stripe.createCheckout.mockResolvedValueOnce(response);
    await expect(complete(await claim(offer.id), stripe)).resolves.toMatchObject({ status: "checkout" });
    expect(stripe.createCheckout.mock.calls[0]).toEqual(stripe.createCheckout.mock.calls[1]);
    expect((await claim(offer.id)).checkoutSessionId).toBe(response.id);
  });

  it("rejects a first attempt when the offer has less than Stripe’s minimum remaining duration", async () => {
    const offer = await fixture(new Date(now.getTime() + 29 * 60_000));
    await expect(claim(offer.id)).rejects.toMatchObject({ reason: "expired" });
  });

  it("recovers a completed session whose original response was lost and does not create a second session", async () => {
    const offer = await fixture();
    const attempt = await claim(offer.id);
    const stripe = provider();
    stripe.findCheckoutSession.mockResolvedValue({ status: "complete" });
    const later = new Date(attempt.checkoutAttempt!.expiresAt * 1000 + 61_000);
    await expect(complete(attempt, stripe, later)).resolves.toMatchObject({ status: "verifying" });
    expect(stripe.createCheckout).not.toHaveBeenCalled();
    expect(stripe.findCheckoutSession).toHaveBeenCalledWith(expect.objectContaining({ offerId: offer.id, attemptKey: attempt.checkoutAttemptKey }));
  });

  it("creates a fresh attempt only after Stripe confirms a previous saved session expired", async () => {
    const offer = await fixture();
    const stripe = provider();
    const attempt = await claim(offer.id);
    stripe.createCheckout.mockResolvedValueOnce({ ...stripeResponse, id: "cs_test_expired" });
    await complete(attempt, stripe);
    stripe.retrieveCheckoutSession.mockResolvedValueOnce({ status: "expired" });
    await complete(await claim(offer.id), stripe);
    expect(stripe.createCheckout.mock.calls[0]![0].checkoutAttemptKey).not.toBe(stripe.createCheckout.mock.calls[1]![0].checkoutAttemptKey);
  });

  it("confirms payment only after a signed event and ignores subsequent expiration and duplicate delivery", async () => {
    const offer = await fixture();
    const attempt = await claim(offer.id);
    const stripe = provider();
    const session = { ...stripeResponse, id: "cs_test_signed_event" };
    stripe.createCheckout.mockResolvedValueOnce(session);
    await complete(attempt, stripe);
    const eventIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const subscription = `sub_${randomUUID()}`;
    const event = (id: string, type: string, paymentStatus: string, livemode = false) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({ id, type, created: timestamp, livemode, data: { object: {
        id: session.id, customer: `cus_${offer.customerId}`, subscription, currency: "usd", payment_status: paymentStatus,
        metadata: { offer_id: offer.id, customer_id: offer.customerId, checkout_attempt_key: attempt.checkoutAttemptKey },
      } } });
      const signature = createHmac("sha256", config.webhookSecret).update(`${timestamp}.${body}`).digest("hex");
      return new Request("https://app.example.test/api/webhooks/stripe", { method: "POST", body,
        headers: { "stripe-signature": `t=${timestamp},v1=${signature}` },
      });
    };
    vi.stubEnv("STRIPE_BILLING_ENABLED", "true");
    vi.stubEnv("STRIPE_SECRET_KEY", config.secretKey);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", config.webhookSecret);
    vi.stubEnv("APP_BASE_URL", config.appBaseUrl);
    try {
      expect((await stripeWebhook(event(eventIds[0]!, "checkout.session.completed", "paid", true))).status).toBe(400);
      expect((await stripeWebhook(event(eventIds[1]!, "checkout.session.completed", "unpaid"))).status).toBe(200);
      expect((await claim(offer.id)).status).toBe("checkout_pending");
      const duplicates = await Promise.all(Array.from({ length: 2 }, () => stripeWebhook(event(eventIds[2]!, "checkout.session.async_payment_succeeded", "paid"))));
      expect(duplicates.map((response) => response.status)).toEqual([200, 200]);
      expect((await stripeWebhook(event(eventIds[3]!, "checkout.session.expired", "unpaid"))).status).toBe(200);
      await withBusinessTransaction(client!.db, { actorType: "system" }, async (tx) => {
        const [paid] = await tx.select().from(commercialOffers).where(eq(commercialOffers.id, offer.id)).limit(1);
        const subscriptions = await tx.select().from(commercialSubscriptions).where(eq(commercialSubscriptions.stripeSubscriptionId, subscription));
        expect(paid).toMatchObject({ status: "paid", checkoutSessionId: session.id, checkoutFailedAt: null });
        expect(subscriptions).toHaveLength(1);
      });
    } finally {
      vi.unstubAllEnvs();
      await withBusinessTransaction(client!.db, { actorType: "system" }, async (tx) => {
        for (const id of eventIds) await tx.delete(stripeWebhookEvents).where(eq(stripeWebhookEvents.stripeEventId, id));
      });
    }
  });

  it("records the net first invoice and full renewal, with commissions on discounted recurring lines only", async () => {
    const admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    const offer = await fixture(undefined, { monthlyAmountCents: 30_000, setupAmountCents: 70_000, discountAmountCents: 10_000 });
    const ownerId = randomUUID();
    const affiliateId = randomUUID();
    const subscriptionId = `sub_${randomUUID()}`;
    const stripeCustomerId = `cus_${randomUUID()}`;
    const firstInvoice = `in_${randomUUID()}`;
    const renewalInvoice = `in_${randomUUID()}`;
    const eventIds = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const at = Math.floor(Date.now() / 1000);
    function event(id: string, type: string, object: Record<string, unknown>, created = at) {
      const body = JSON.stringify({ id, type, created, livemode: false, data: { object } });
      const signature = createHmac("sha256", config.webhookSecret).update(`${at}.${body}`).digest("hex");
      return new Request(`${config.appBaseUrl}/api/webhooks/stripe`, {
        method: "POST", body, headers: { "stripe-signature": `t=${at},v1=${signature}` },
      });
    }
    vi.stubEnv("STRIPE_BILLING_ENABLED", "true");
    vi.stubEnv("STRIPE_SECRET_KEY", config.secretKey);
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", config.webhookSecret);
    vi.stubEnv("APP_BASE_URL", config.appBaseUrl);
    vi.stubEnv("AFFILIATE_COMMISSION_HOLD_DAYS", "30");
    try {
      await admin.db.insert(users).values({ id: ownerId, email: `${ownerId}@example.invalid`, normalizedEmail: `${ownerId}@example.invalid` });
      await admin.db.insert(affiliateProfiles).values({ id: affiliateId, userId: ownerId, referralCode: `fixture-${ownerId}`, commissionRateBps: 3100, status: "active" });
      await admin.db.update(commercialCustomers).set({ affiliateProfileId: affiliateId, commissionRateBps: 2500 }).where(eq(commercialCustomers.id, offer.customerId));
      const attempt = await claim(offer.id);
      const stripe = provider();
      await complete(attempt, stripe);
      const metadata = { offer_id: offer.id, customer_id: offer.customerId, checkout_attempt_key: attempt.checkoutAttemptKey };
      expect((await stripeWebhook(event(eventIds[0]!, "checkout.session.completed", {
        id: stripeResponse.id, customer: stripeCustomerId, subscription: subscriptionId, currency: "usd", payment_status: "paid", metadata,
      }))).status).toBe(200);
      const recurring = { amount: 30_000, parent: { type: "subscription_item_details", subscription_item_details: { proration: false } } };
      const sharedInvoice = { currency: "usd", customer: stripeCustomerId, parent: { subscription_details: { subscription: subscriptionId, metadata } } };
      const initial = { ...sharedInvoice, id: firstInvoice, amount_paid: 90_000, lines: { data: [
        { ...recurring, discount_amounts: [{ amount: 3_000 }] },
        { amount: 70_000, parent: { type: "invoice_item_details" }, discount_amounts: [{ amount: 7_000 }] },
      ] } };
      const first = () => stripeWebhook(event(eventIds[1]!, "invoice.paid", initial));
      expect((await Promise.all([first(), first()])).map(response => response.status)).toEqual([200, 200]);
      expect((await stripeWebhook(event(eventIds[2]!, "invoice.paid", {
        ...sharedInvoice, id: renewalInvoice, amount_paid: 30_000, lines: { data: [recurring] },
      }, at + 10))).status).toBe(200);
      expect((await stripeWebhook(event(eventIds[3]!, "invoice.payment_failed", { ...initial, amount_due: 90_000 }, at - 10))).status).toBe(200);
      const payments = await admin.db.select().from(commercialPayments).where(eq(commercialPayments.customerId, offer.customerId));
      const invoices = Object.fromEntries(payments.filter(row => row.kind === "invoice").map(row => [row.stripeObjectId, row]));
      expect(Object.keys(invoices)).toHaveLength(2);
      expect(invoices[firstInvoice]).toMatchObject({ status: "paid", amountCents: 90_000 });
      expect(invoices[renewalInvoice]).toMatchObject({ status: "paid", amountCents: 30_000 });
      const commissions = await admin.db.select().from(commercialCommissions).where(eq(commercialCommissions.customerId, offer.customerId));
      expect(commissions).toHaveLength(2);
      expect(commissions.find(row => row.paymentId === invoices[firstInvoice]!.id)).toMatchObject({ amountCents: 27_000, commissionCents: 6_750, commissionRateBps: 2500 });
      expect(commissions.find(row => row.paymentId === invoices[renewalInvoice]!.id)).toMatchObject({ amountCents: 30_000, commissionCents: 7_500 });
      for (const commission of commissions) {
        expect(commission.status).toBe("pending");
        expect(Math.abs(commission.clearsAt.getTime() - Date.now() - 30 * 86_400_000)).toBeLessThan(60_000);
      }
    } finally {
      vi.unstubAllEnvs();
      await admin.db.delete(commercialCustomers).where(eq(commercialCustomers.id, offer.customerId));
      for (const id of eventIds) await admin.db.delete(stripeWebhookEvents).where(eq(stripeWebhookEvents.stripeEventId, id));
      await admin.db.delete(affiliateProfiles).where(eq(affiliateProfiles.id, affiliateId));
      await admin.db.delete(users).where(eq(users.id, ownerId));
      await admin.pool.end();
    }
  });
});
