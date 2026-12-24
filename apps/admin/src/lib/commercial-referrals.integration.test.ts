import { createHmac, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CommercialReferralSubmission } from "@lobbystack/contracts";
import {
  affiliateProfiles, commercialCommissions, commercialCustomers, commercialOffers, commercialPricingSettings, commercialReferrals,
  createDatabaseClient, platformAdminAuditEvents, stripeWebhookEvents, users, withBusinessTransaction,
} from "@lobbystack/db";
import {
  createCommercialReferralOffer, defaultCommercialPricingSettings, listAffiliateCommercialReferrals, pricingAffiliateForUser,
  quoteForAffiliate, readCommercialPricingSettings, reviewCommercialReferral, saveCommercialPricingSettings, submitCommercialReferral,
} from "@lobbystack/domain";
import { StripeBillingProvider } from "@lobbystack/providers";
import { GET as getReferralLink } from "../../app/api/checkout/affiliate/[code]/route";
import { POST as publicInquiry } from "../../app/api/checkout/affiliate/[code]/inquiry/route";
import { POST as startPrivateCheckout } from "../../app/api/checkout/offers/[token]/route";
import { POST as stripeWebhook } from "../../app/api/webhooks/stripe/route";
import { checkoutDigest, claimCheckoutAttempt, continueCheckoutAttempt } from "./commercial-checkout-attempt";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl && (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname) || !/test/i.test(new URL(testUrl).pathname))) {
  throw new Error("Referral integration tests require an isolated local test database.");
}

const url = "https://app.example.test";
const stripeConfig = { appBaseUrl: url, secretKey: "sk_test_example", webhookSecret: "whsec_example" };
const settings = {
  ...defaultCommercialPricingSettings,
  costs: { ...Object.fromEntries(Object.keys(defaultCommercialPricingSettings.costs).map(key => [key, 0])), infrastructure: 100_000_000 } as typeof defaultCommercialPricingSettings.costs,
  paymentRateBps: 0, safetyBufferBps: 0, setupFeeCents: 5_000,
};

describe.skipIf(!testUrl)("restricted commercial referral and pricing workflow", () => {
  beforeEach(() => { vi.spyOn(StripeBillingProvider.prototype, "retrieveInvoicePaymentIntentId").mockResolvedValue(null); });
  it("attributes no-plan inquiries, approves a protected private offer, settles and adjusts observed commissions", async () => {
    const admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    const app = createDatabaseClient("lobbystack_app");
    const ids = Array.from({ length: 3 }, () => randomUUID());
    const [ownerId, secondId, actorUserId] = ids as [string, string, string];
    const codes = [`ref-${ownerId}`, `ref-${secondId}`];
    const eventIds: string[] = [];
    const email = `${randomUUID()}@example.invalid`;
    const closedEmail = `${randomUUID()}@example.invalid`;
    const draft: CommercialReferralSubmission = {
      details: { businessName: "HVAC Review", contactName: "Synthetic Contact", email, phone: "+14155550123", industry: "HVAC" },
      usage: { leads: 100, inboundCalls: null, callSeconds: 90, locations: 1, capabilities: ["voice"], requirements: "" },
    };
    const asSystem = <T>(fn: Parameters<typeof withBusinessTransaction<T>>[2]) => withBusinessTransaction(app.db, { actorType: "system", userId: actorUserId }, fn);
    const before = await admin.db.select().from(commercialPricingSettings);
    vi.stubEnv("NEXT_PUBLIC_AFFILIATE_PROGRAM_ENABLED", "true");
    vi.stubEnv("STRIPE_BILLING_ENABLED", "false");
    const id = randomUUID();
    const stripeCustomer = `cus_${id}`;
    const subscription = `sub_${id}`;
    const sessionId = `cs_test_${id}`;
    const invoiceId = `in_${id}`;
    const renewalInvoiceId = `in_renew_${id}`;
    const intentId = `pi_${id}`;
    const retrieveCharge = vi.spyOn(StripeBillingProvider.prototype, "retrieveCharge");
    const providerCheckout = vi.spyOn(StripeBillingProvider.prototype, "createCheckout").mockRejectedValue(new Error("Unexpected external checkout"));
    let customerId: string | undefined;
    let blankCustomerId: string | undefined;
    try {
      await admin.db.insert(users).values(ids.map(userId => ({ id: userId, email: `${userId}@example.invalid`, normalizedEmail: `${userId}@example.invalid`,
        ...(userId === actorUserId ? { platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true } : {}),
      })));
      const profiles = await admin.db.insert(affiliateProfiles).values([
        { userId: ownerId, referralCode: codes[0]!, status: "active", commissionRateBps: 2500 },
        { userId: secondId, referralCode: codes[1]!, status: "active", commissionRateBps: 2000 },
      ]).returning();
      await expect(app.pool.query("select assumptions from public.commercial_pricing_settings")).rejects.toMatchObject({ code: "42501" });
      await expect(app.pool.query("select estimate from public.commercial_referrals")).rejects.toMatchObject({ code: "42501" });

      const context = (code: string) => ({ params: Promise.resolve({ code }) });
      const link = await getReferralLink(new Request(`${url}/api/checkout/affiliate/${codes[0]}`), context(codes[0]!));
      expect(link.status).toBe(200);
      expect(await link.json()).toEqual({ plans: [], inquiryAvailable: true });
      const submit = (code: string, submission: CommercialReferralSubmission) => publicInquiry(
        new Request(`${url}/api/checkout/affiliate/${code}/inquiry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(submission) }),
        context(code),
      );
      expect((await submit("unknown-affiliate", draft)).status).toBe(404);
      expect((await submit(codes[0]!, draft)).status).toBe(202);
      expect((await submit(codes[0]!, draft)).status).toBe(202);
      expect((await submit(codes[1]!, draft)).status).toBe(202);
      const referral = (await admin.db.select().from(commercialReferrals).where(eq(commercialReferrals.email, email)))[0]!;
      expect(referral).toMatchObject({ affiliateProfileId: profiles[0]!.id, status: "submitted", customerId: null });
      expect(await asSystem(tx => listAffiliateCommercialReferrals(tx, secondId))).toEqual([]);

      const initial = await asSystem(tx => readCommercialPricingSettings(tx));
      const update = await asSystem(tx => saveCommercialPricingSettings(tx, { actorUserId, expectedVersion: initial.version, assumptions: settings }));
      expect(update.version).toBe(initial.version + 1);
      await expect(asSystem(tx => saveCommercialPricingSettings(tx, { actorUserId, expectedVersion: initial.version, assumptions: settings }))).rejects.toMatchObject({ status: 409 });
      const quote = await asSystem(tx => quoteForAffiliate(tx, ownerId, draft.usage));
      expect(quote).toEqual({ monthlyCents: 40_000, setupCents: 5_000, includedVoiceMinutes: 53, potentialMonthlyCommissionCents: 10_000,
        estimatedInboundCalls: 35, callsEstimated: true, durationEstimated: false, available: true });
      await asSystem(async tx => {
        const affiliate = await pricingAffiliateForUser(tx, ownerId);
        await submitCommercialReferral(tx, affiliate, { ...draft, details: { ...draft.details, email: closedEmail } });
        const duplicate = await submitCommercialReferral(tx, affiliate, draft);
        expect(duplicate).toBe(referral.id);
      });
      await asSystem(tx => reviewCommercialReferral(tx, { id: referral.id, actorUserId, status: "under_review", usage: draft.usage }));
      const reviewed = (await admin.db.select().from(commercialReferrals).where(eq(commercialReferrals.id, referral.id)))[0]!;
      const terms = {
        referralId: referral.id, actorUserId, offerId: randomUUID(), tokenHash: checkoutDigest(randomUUID()), planName: "Private HVAC",
        monthlyAmountCents: 40_000, setupAmountCents: 5_000, expiresAt: null,
        expectedVersion: update.version, expectedReferralUpdatedAt: reviewed.updatedAt.toISOString(), includedVoiceMinutes: 53, includedOutboundCalls: 0,
      };
      await expect(asSystem(tx => createCommercialReferralOffer(tx, { ...terms, monthlyAmountCents: 30_000 }))).rejects.toMatchObject({ status: 422 });
      await expect(asSystem(tx => createCommercialReferralOffer(tx, { ...terms, expectedReferralUpdatedAt: new Date(0).toISOString() }))).rejects.toMatchObject({ status: 409 });
      const offers = await Promise.allSettled(Array.from({ length: 2 }, () => asSystem(tx => createCommercialReferralOffer(tx, terms))));
      const one = offers.find(result => result.status === "fulfilled");
      expect(offers.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      if (one?.status !== "fulfilled") throw new Error("Expected a reusable commercial offer");
      const offer = one.value;
      customerId = offer.customerId;
      expect((await admin.db.select().from(commercialCustomers).where(eq(commercialCustomers.id, customerId)))[0])
        .toMatchObject({ affiliateProfileId: profiles[0]!.id, commissionRateBps: 2500 });
      expect((await admin.db.select().from(commercialOffers).where(eq(commercialOffers.id, offer.id)))[0])
        .toMatchObject({ allowPromotionCodes: false, leadAllowance: 100, monthlyAmountCents: 40_000 });
      await asSystem(tx => reviewCommercialReferral(tx, { id: referral.id, actorUserId, status: "offer_sent" }));
      expect((await asSystem(tx => listAffiliateCommercialReferrals(tx, ownerId))).find(row => row.id === referral.id)?.status).toBe("offer_sent");
      const audit = await admin.db.select().from(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, actorUserId));
      expect(audit.map(row => row.action)).toEqual(expect.arrayContaining(["commercial.pricing.updated", "commercial.referral.offer_approved"]));

      // Subsequent pricing changes leave the approved price and economics snapshot intact.
      await asSystem(tx => saveCommercialPricingSettings(tx, { actorUserId, expectedVersion: update.version, assumptions: { ...settings, monthlyFloorCents: 60_000 } }));
      const [approved] = await admin.db.select().from(commercialReferrals).where(eq(commercialReferrals.id, referral.id));
      expect(approved?.approval).toMatchObject({ configuration: { version: update.version }, estimate: { proposedMonthlyCents: 40_000 }, setupAmountCents: 5_000 });

      vi.stubEnv("STRIPE_BILLING_ENABLED", "true");
      vi.stubEnv("STRIPE_SECRET_KEY", stripeConfig.secretKey);
      vi.stubEnv("STRIPE_WEBHOOK_SECRET", stripeConfig.webhookSecret);
      vi.stubEnv("APP_BASE_URL", url);
      const [blankCustomer] = await admin.db.insert(commercialCustomers).values({ name: "Existing private prospect" }).returning({ id: commercialCustomers.id });
      blankCustomerId = blankCustomer!.id;
      const token = `${randomUUID()}-legacy`;
      await admin.db.insert(commercialOffers).values({
        customerId: blankCustomerId, tokenHash: checkoutDigest(token), planName: "Legacy private offer", monthlyAmountCents: 40_000,
      });
      const crossed = await startPrivateCheckout(new Request(`${url}/api/checkout/offers/${token}`, {
        method: "POST", body: JSON.stringify({ name: "Test prospect", email }), headers: { "content-type": "application/json" },
      }), { params: Promise.resolve({ token }) });
      expect(crossed.status).toBe(409);
      expect(await crossed.json()).toEqual({ status: "unavailable" });
      expect(providerCheckout).not.toHaveBeenCalled();
      const details = { email, stripeCustomerId: null };
      const now = new Date();
      const attempt = await asSystem(async tx => {
        const [row] = await tx.select().from(commercialOffers).where(eq(commercialOffers.id, offer.id)).for("update").limit(1);
        return claimCheckoutAttempt(tx, row!, details, stripeConfig, now);
      });
      await continueCheckoutAttempt({
        db: app.db, offer: attempt, config: stripeConfig, now, cancelPath: "/checkout/example",
        provider: { createCheckout: vi.fn().mockResolvedValue({ id: sessionId, url: "https://checkout.stripe.com/test" }), retrieveCheckoutSession: vi.fn(), findCheckoutSession: vi.fn() },
        replace: (tx, row, at) => claimCheckoutAttempt(tx, row, details, stripeConfig, at),
      });
      const metadata = { offer_id: offer.id, customer_id: customerId, checkout_attempt_key: attempt.checkoutAttemptKey };
      const timestamp = Math.floor(now.getTime() / 1_000);
      const makeEvent = (type: string, object: Record<string, unknown>, created = timestamp) => {
        const eventId = `evt_${randomUUID()}`;
        eventIds.push(eventId);
        const body = JSON.stringify({ id: eventId, type, created, livemode: false, data: { object } });
        const signature = createHmac("sha256", stripeConfig.webhookSecret).update(`${timestamp}.${body}`).digest("hex");
        return () => stripeWebhook(new Request(`${url}/api/webhooks/stripe`, { method: "POST", body, headers: { "stripe-signature": `t=${timestamp},v1=${signature}` } }));
      };
      expect((await makeEvent("checkout.session.completed", { id: sessionId, customer: stripeCustomer, subscription, currency: "usd", payment_status: "paid", metadata })()).status).toBe(200);
      const recurring = { amount: 40_000, parent: { type: "subscription_item_details" } };
      const invoice = { customer: stripeCustomer, currency: "usd", parent: { subscription_details: { subscription, metadata } } };
      const paid = makeEvent("invoice.paid", { ...invoice, id: invoiceId, amount_paid: 45_000,
        lines: { data: [recurring, { amount: 5_000, parent: { type: "invoice_item_details" } }] },
      });
      expect((await Promise.all([paid(), paid()])).map(response => response.status)).toEqual([200, 200]);
      const converted = (await asSystem(tx => listAffiliateCommercialReferrals(tx, ownerId))).find(row => row.id === referral.id);
      expect(converted).toMatchObject({ status: "converted", confirmedCommissionCents: 10_000 });
      expect((await makeEvent("invoice.paid", { ...invoice, id: renewalInvoiceId, amount_paid: 40_000, payment_intent: intentId, lines: { data: [recurring] } }, timestamp + 1)()).status).toBe(200);

      retrieveCharge.mockResolvedValueOnce({ id: `ch_refund_${id}`, customer: stripeCustomer, paymentIntentId: null });
      expect((await makeEvent("charge.refunded", { id: `ch_refund_${id}`, customer: stripeCustomer, invoice: invoiceId, currency: "usd", amount: 45_000, amount_refunded: 45_000, refunded: true }, timestamp + 2)()).status).toBe(200);
      retrieveCharge.mockResolvedValueOnce({ id: `ch_renew_${id}`, customer: stripeCustomer, paymentIntentId: intentId });
      expect((await makeEvent("charge.dispute.created", { id: `dp_${id}`, charge: `ch_renew_${id}`, amount: 40_000, currency: "usd", status: "needs_response" }, timestamp + 3)()).status).toBe(200);
      const commissions = await admin.db.select().from(commercialCommissions).where(eq(commercialCommissions.customerId, customerId));
      expect(commissions.map(row => [row.status, row.commissionRateBps]).sort()).toEqual([["disputed", 2500], ["voided", 2500]]);
      expect(retrieveCharge).toHaveBeenCalledTimes(2);
      expect(await asSystem(tx => listAffiliateCommercialReferrals(tx, secondId))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      retrieveCharge.mockRestore();
      providerCheckout.mockRestore();
      await admin.db.delete(commercialReferrals).where(inArray(commercialReferrals.email, [email, closedEmail]));
      if (customerId) await admin.db.delete(commercialCustomers).where(eq(commercialCustomers.id, customerId));
      if (blankCustomerId) await admin.db.delete(commercialCustomers).where(eq(commercialCustomers.id, blankCustomerId));
      if (eventIds.length) await admin.db.delete(stripeWebhookEvents).where(inArray(stripeWebhookEvents.stripeEventId, eventIds));
      await admin.db.delete(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, actorUserId));
      await admin.db.delete(users).where(inArray(users.id, ids));
      await admin.db.delete(commercialPricingSettings);
      if (before.length) await admin.db.insert(commercialPricingSettings).values(before);
      await Promise.all([app.pool.end(), admin.pool.end()]);
    }
  }, 30_000);
});
