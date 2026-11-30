import { describe, expect, it, vi } from "vitest";

import Stripe from "stripe";

import { checkoutSessionExpiresAt, StripeBillingProvider, stripeCheckoutFailureDetails } from "./stripeBilling";

type FakeStripe = {
  coupons: { create: ReturnType<typeof vi.fn>; retrieve: ReturnType<typeof vi.fn> };
  prices: { retrieve: ReturnType<typeof vi.fn> };
  checkout: { sessions: { create: ReturnType<typeof vi.fn> } };
  billingPortal: { sessions: { create: ReturnType<typeof vi.fn> } };
  charges: { retrieve: ReturnType<typeof vi.fn> };
  webhooks: { constructEvent: ReturnType<typeof vi.fn> };
};

function fakeStripe(): FakeStripe {
  return {
    coupons: { create: vi.fn().mockResolvedValue({ id: "coupon_once" }), retrieve: vi.fn() },
    prices: { retrieve: vi.fn() },
    checkout: { sessions: { create: vi.fn().mockResolvedValue({ id: "cs_test_1", url: "https://checkout.stripe.test/session" }) } },
    billingPortal: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://billing.stripe.test/session" }) } },
    charges: { retrieve: vi.fn().mockResolvedValue({ id: "ch_123", customer: "cus_123", payment_intent: "pi_123" }) },
    webhooks: { constructEvent: vi.fn().mockReturnValue({ id: "evt_1", type: "invoice.paid" }) },
  };
}

const discountedOffer = {
  customerEmail: "sandbox@example.test", planName: "LMC Monthly", monthlyAmountCents: 30_000,
  setupAmountCents: 70_000, discountAmountCents: 10_000, currency: "usd",
  offerId: "7ef48c86-521f-4624-902f-cea5da108238", customerRecordId: "commercial-customer",
  checkoutAttemptKey: "stable-attempt", successUrl: "https://example.test/success", cancelUrl: "https://example.test/cancel",
};

describe("StripeBillingProvider", () => {
  it("keeps checkout expires_at stable across retries of one idempotency attempt", () => {
    const attemptStartedAt = new Date("2026-11-29T12:00:00.000Z");
    const first = checkoutSessionExpiresAt(attemptStartedAt, new Date("2026-12-30T00:00:00.000Z"));
    const retriedAt = new Date(attemptStartedAt.getTime() + 4 * 60_000);
    const retry = checkoutSessionExpiresAt(attemptStartedAt, new Date("2026-12-30T00:00:00.000Z"));
    expect(retry).toBe(first);
    expect(first).toBe(Math.floor(attemptStartedAt.getTime() / 1000) + 21 * 60 * 60);
    expect(retriedAt.getTime()).toBeGreaterThan(attemptStartedAt.getTime());
  });

  it("replays the exact checkout parameters and idempotency key after a failed first attempt", async () => {
    const stripe = fakeStripe();
    stripe.checkout.sessions.create.mockRejectedValueOnce(new Error("temporary connection loss"));
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    const checkoutExpiresAt = checkoutSessionExpiresAt(new Date("2026-11-29T12:00:00.000Z"));
    const input = { customerEmail: "buyer@example.test", customerName: "Buyer LLC", planName: "Pilot", monthlyAmountCents: 10_000, setupAmountCents: 0, discountAmountCents: 0, currency: "usd", offerId: "offer-1", checkoutAttemptKey: "attempt-stable", checkoutExpiresAt, customerRecordId: "customer-1", successUrl: "https://app.example.test/success", cancelUrl: "https://app.example.test/cancel" };
    await expect(provider.createCheckout(input)).rejects.toMatchObject({ failureStage: "stripe_session_creation" });
    await expect(provider.createCheckout(input)).resolves.toEqual({ id: "cs_test_1", url: "https://checkout.stripe.test/session" });
    const [firstParams, firstOptions] = stripe.checkout.sessions.create.mock.calls[0]!;
    const [retryParams, retryOptions] = stripe.checkout.sessions.create.mock.calls[1]!;
    expect(retryParams).toEqual(firstParams);
    expect(retryParams.expires_at).toBe(checkoutExpiresAt);
    expect(retryOptions).toEqual(firstOptions);
    expect(retryOptions).toEqual({ idempotencyKey: "commercial-offer-checkout:attempt-stable" });
  });

  it("logs only sanitized Stripe diagnostics and preserves the failing request stage", async () => {
    const stripe = fakeStripe();
    const unsafeError = Object.assign(new Error("sk_live_secret buyer@example.test checkout_token"), {
      type: "StripeInvalidRequestError", code: "idempotency_error", statusCode: 400, requestId: "req_Abc123", param: "name",
    });
    stripe.checkout.sessions.create.mockRejectedValue(unsafeError);
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    let caught: unknown;
    try {
      await provider.createCheckout({ customerEmail: "buyer@example.test", customerName: "Buyer LLC", planName: "Pilot", monthlyAmountCents: 10_000, setupAmountCents: 0, discountAmountCents: 0, currency: "usd", offerId: "offer-safe-id", checkoutAttemptKey: "attempt-1", checkoutExpiresAt: 1_795_945_200, customerRecordId: "customer-safe-id", successUrl: "https://app.example.test/success", cancelUrl: "https://app.example.test/cancel" });
    } catch (error) { caught = error; }
    expect(caught).toMatchObject({ failureStage: "stripe_session_creation" });
    const details = stripeCheckoutFailureDetails(caught);
    expect(details).toEqual({ failureStage: "stripe_session_creation", stripeErrorType: "StripeInvalidRequestError", stripeErrorCode: "idempotency_error", stripeErrorParam: "name", httpStatus: 400, requestId: "req_Abc123", networkErrorCode: null, validationMessage: "Stripe rejected the name parameter." });
    expect(JSON.stringify(details)).not.toMatch(/sk_live_secret|buyer@example\.test|checkout_token/);
  });

  it("extracts a network error code without exposing the transport error message", () => {
    const error = Object.assign(new Error("https://api.stripe.com/v1?token=secret"), { type: "StripeConnectionError", detail: Object.assign(new Error("sensitive detail"), { code: "ECONNRESET" }) });
    const details = stripeCheckoutFailureDetails(error, "stripe_session_creation");
    expect(details).toMatchObject({ failureStage: "stripe_session_creation", stripeErrorType: "StripeConnectionError", networkErrorCode: "ECONNRESET" });
    expect(JSON.stringify(details)).not.toMatch(/api\.stripe\.com|token=secret|sensitive detail/);
  });

  it("creates a subscription with a one-time setup fee and idempotent discount", async () => {
    const stripe = fakeStripe();
    stripe.checkout.sessions.create.mockImplementation(async params => {
      if ("discounts" in params && "allow_promotion_codes" in params) {
        throw new Error("You may only specify one of these parameters: allow_promotion_codes, discounts.");
      }
      return { id: "cs_test_1", url: "https://checkout.stripe.test/session" };
    });
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await expect(provider.createCheckout({ customerEmail: "owner@example.test", customerName: "Example Co", planName: "Growth", monthlyAmountCents: 49_900, setupAmountCents: 74_900, discountAmountCents: 10_000, currency: "usd", offerId: "offer-1", customerRecordId: "customer-1", successUrl: "https://app.example.test/checkout/success", cancelUrl: "https://app.example.test/checkout/canceled" })).resolves.toEqual({ id: "cs_test_1", url: "https://checkout.stripe.test/session" });
    expect(stripe.coupons.create).toHaveBeenCalledWith(expect.objectContaining({ amount_off: 10_000, duration: "once", currency: "usd" }), { idempotencyKey: expect.stringMatching(/^commercial-offer-discount:v2:[a-f0-9]{64}$/) });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(expect.objectContaining({ mode: "subscription", customer_email: "owner@example.test", line_items: [{ price_data: expect.objectContaining({ unit_amount: 49_900, recurring: { interval: "month" } }), quantity: 1 }, { price_data: expect.objectContaining({ unit_amount: 74_900 }), quantity: 1 }], discounts: [{ coupon: "coupon_once" }] }), { idempotencyKey: "commercial-offer-checkout:offer-1" });
    expect(stripe.checkout.sessions.create.mock.calls[0]![0]).not.toHaveProperty("allow_promotion_codes");
  });

  it("reuses an authorized customer ID for checkout and rejects non-recurring offers", async () => {
    const stripe = fakeStripe();
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await provider.createCheckout({ customerEmail: "owner@example.test", customerName: "Example Co", customerId: "cus_saved", planName: "Custom", monthlyAmountCents: 10_000, setupAmountCents: 0, discountAmountCents: 0, currency: "usd", offerId: "offer-2", customerRecordId: "customer-2", successUrl: "https://app.example.test/success", cancelUrl: "https://app.example.test/cancel" });
    const [params] = stripe.checkout.sessions.create.mock.calls[0]!;
    expect(params).toEqual(expect.objectContaining({ customer: "cus_saved" }));
    expect(params).not.toHaveProperty("customer_email");
    await expect(provider.createCheckout({ ...discountedOffer, planName: "One-time", monthlyAmountCents: 0, setupAmountCents: 100, discountAmountCents: 0 }))
      .rejects.toMatchObject({ code: "invalid_checkout_configuration", message: expect.stringContaining("monthly price") });
  });

  it.each([[70_000, 90_000], [0, 20_000]])("recovers a UUID offer with a setup fee of %i cents and charges %i cents initially", async (setupAmountCents, initial) => {
    const stripe = fakeStripe();
    stripe.coupons.create.mockImplementation(async (params, options) => {
      if (params.name.length > 40 || !options.idempotencyKey.startsWith("commercial-offer-discount:v2:")) {
        throw Object.assign(new Error("Name must be at most 40 characters"), { type: "StripeInvalidRequestError", param: "name" });
      }
      return { id: params.id };
    });
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    const input = { ...discountedOffer, setupAmountCents };
    await Promise.all([provider.createCheckout(input), provider.createCheckout(input)]);
    const [coupon, couponRequest] = stripe.coupons.create.mock.calls[0]!;
    expect(coupon).toEqual({ id: expect.stringMatching(/^lmc_[a-f0-9]{64}$/), amount_off: 10_000, currency: "usd", duration: "once", name: "LMC offer discount", metadata: { offer_id: input.offerId } });
    expect(stripe.coupons.create.mock.calls[1]).toEqual([coupon, couponRequest]);
    const [session, sessionRequest] = stripe.checkout.sessions.create.mock.calls[0]!;
    expect(session.discounts).toEqual([{ coupon: coupon.id }]);
    expect(session.line_items.reduce((total: number, line: { price_data: { unit_amount: number } }) => total + line.price_data.unit_amount, 0) - coupon.amount_off).toBe(initial);
    expect(session.line_items[0].price_data).toMatchObject({ unit_amount: 30_000, recurring: { interval: "month" }, currency: "usd" });
    expect(stripe.checkout.sessions.create.mock.calls[1]).toEqual([session, sessionRequest]);
    expect(sessionRequest.idempotencyKey).toBe("commercial-offer-checkout:stable-attempt");
  });

  it.each([{}, { amount_off: 12_000 }, { currency: "eur" }, { duration: "forever" }, { valid: false }, { metadata: { offer_id: "foreign" } },
    { applies_to: { products: ["prod_restricted"] } }])(
    "only reuses the existing offer coupon when its persisted settings match %o",
    async (changes) => {
      const stripe = fakeStripe();
      stripe.coupons.create.mockRejectedValue({ code: "resource_already_exists" });
      stripe.coupons.retrieve.mockImplementation(async id => ({
        id, valid: true, amount_off: 10_000, currency: "usd", duration: "once",
        metadata: { offer_id: discountedOffer.offerId }, max_redemptions: null, redeem_by: null, ...changes,
      }));
      const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
      if (Object.keys(changes).length) {
        await expect(provider.createCheckout(discountedOffer)).rejects.toMatchObject({ failureStage: "stripe_coupon_creation", cause: { code: "invalid_checkout_configuration" } });
        expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
      } else {
        await expect(provider.createCheckout(discountedOffer)).resolves.toMatchObject({ id: "cs_test_1" });
        expect(stripe.checkout.sessions.create.mock.calls[0]![0].discounts).toEqual([{ coupon: stripe.coupons.retrieve.mock.calls[0]![0] }]);
      }
    },
  );

  it.each([-1, 100.25, Number.NaN, 99_951, 100_000])("rejects invalid or excessive discount %s before provider calls", async (discountAmountCents) => {
    const stripe = fakeStripe();
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await expect(provider.createCheckout({ ...discountedOffer, stripePriceId: "price_saved", discountAmountCents })).rejects.toMatchObject({ code: "invalid_discount" });
    expect(stripe.prices.retrieve).not.toHaveBeenCalled();
    expect(stripe.coupons.create).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("prevents a saved price with a different currency from creating the coupon or checkout", async () => {
    const stripe = fakeStripe();
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await expect(provider.createCheckout({ ...discountedOffer, currency: "eur" })).rejects.toMatchObject({ code: "invalid_checkout_configuration" });
    expect(stripe.prices.retrieve).not.toHaveBeenCalled();
    stripe.prices.retrieve.mockResolvedValue({ id: "price_saved", active: true, currency: "eur", unit_amount: 30_000, recurring: { interval: "month", interval_count: 1 } });
    await expect(provider.createCheckout({ ...discountedOffer, stripePriceId: "price_saved" })).rejects.toMatchObject({ failureStage: "stripe_price_retrieval", cause: { code: "invalid_checkout_configuration" } });
    expect(stripe.coupons.create).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("supports a customer-specific recurring price with no setup fee or predefined Stripe Price", async () => {
    const stripe = fakeStripe();
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await provider.createCheckout({ customerEmail: "buyer@example.test", customerName: "Buyer LLC", planName: "Negotiated pilot", monthlyAmountCents: 17_342, setupAmountCents: 0, discountAmountCents: 0, currency: "usd", offerId: "custom-1", customerRecordId: "customer-1", successUrl: "https://app.example.test/success", cancelUrl: "https://app.example.test/cancel" });
    const [params] = stripe.checkout.sessions.create.mock.calls[0]!;
    expect(params.line_items).toEqual([{ price_data: expect.objectContaining({ unit_amount: 17_342, recurring: { interval: "month" }, product_data: { name: "Negotiated pilot" } }), quantity: 1 }]);
    expect(params.allow_promotion_codes).toBe(true);
  });

  it("creates a customer portal session and verifies webhook signatures through the SDK", async () => {
    const stripe = fakeStripe();
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await expect(provider.createPortalSession({ customerId: "cus_123", returnUrl: "https://app.example.test/settings/plan" })).resolves.toEqual({ url: "https://billing.stripe.test/session" });
    expect(provider.constructEvent("{}", "t=1,v1=signature", "whsec_test")).toEqual({ id: "evt_1", type: "invoice.paid" });
    expect(stripe.webhooks.constructEvent).toHaveBeenCalledWith("{}", "t=1,v1=signature", "whsec_test");
  });

  it("resolves a dispute charge to its invoice and customer", async () => {
    const stripe = fakeStripe();
    const provider = new StripeBillingProvider("sk_test_unit", stripe as unknown as Stripe);
    await expect(provider.retrieveCharge("ch_123")).resolves.toEqual({ id: "ch_123", customer: "cus_123", paymentIntentId: "pi_123" });
    expect(stripe.charges.retrieve).toHaveBeenCalledWith("ch_123");
  });
});
