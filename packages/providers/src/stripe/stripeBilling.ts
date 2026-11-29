import { createHash } from "node:crypto";
import Stripe from "stripe";

export const STRIPE_CHECKOUT_FAILURE_STAGES = [
  "checkout_rate_limit",
  "checkout_configuration",
  "checkout_offer_claim",
  "checkout_customer_validation",
  "checkout_offer_persist",
  "stripe_client_initialization",
  "stripe_price_retrieval",
  "stripe_coupon_creation",
  "stripe_session_creation",
  "stripe_session_response",
  "stripe_session_lookup",
  "checkout_route",
  "offer_state_reset",
] as const;
export type StripeCheckoutFailureStage = (typeof STRIPE_CHECKOUT_FAILURE_STAGES)[number];

export class StripeCheckoutStageError extends Error {
  constructor(readonly failureStage: StripeCheckoutFailureStage, cause: unknown) {
    super("Stripe checkout operation failed.", { cause });
    this.name = "StripeCheckoutStageError";
  }
}

/** Expires a Stripe session 21 hours after its attempt began, bounded by the offer expiry. */
export function checkoutSessionExpiresAt(attemptStartedAt: Date, offerExpiresAt?: Date | null): number {
  const attemptExpiry = Math.floor(attemptStartedAt.getTime() / 1000) + 21 * 60 * 60;
  return offerExpiresAt ? Math.min(attemptExpiry, Math.floor(offerExpiresAt.getTime() / 1000)) : attemptExpiry;
}

function safeDiagnosticString(value: unknown, pattern: RegExp, maxLength = 64): string | null {
  if (typeof value !== "string" || !pattern.test(value)) return null;
  return value.slice(0, maxLength);
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** Extracts only non-sensitive Stripe/network diagnostics. Error messages and raw payloads are deliberately omitted. */
export function stripeCheckoutFailureDetails(error: unknown, fallbackStage: StripeCheckoutFailureStage = "checkout_route") {
  const wrapper = objectValue(error);
  const cause = wrapper?.cause;
  const root = error instanceof StripeCheckoutStageError ? cause : error;
  const rootRecord = objectValue(root);
  const raw = objectValue(rootRecord?.raw);
  const nestedCause = objectValue(rootRecord?.cause);
  const detail = objectValue(rootRecord?.detail ?? raw?.detail);
  const type = safeDiagnosticString(rootRecord?.type ?? rootRecord?.name, /^[A-Za-z][A-Za-z0-9_.-]*$/);
  const errorCode = safeDiagnosticString(rootRecord?.code, /^[A-Za-z][A-Za-z0-9_.-]*$/);
  const statusCandidate = rootRecord?.statusCode ?? rootRecord?.status;
  const httpStatus = typeof statusCandidate === "number" && Number.isInteger(statusCandidate) && statusCandidate >= 100 && statusCandidate <= 599 ? statusCandidate : null;
  const requestId = safeDiagnosticString(rootRecord?.requestId ?? raw?.requestId, /^req_[A-Za-z0-9]+$/);
  const networkCode = [nestedCause?.code, detail?.code, objectValue(detail?.cause)?.code, objectValue(raw?.cause)?.code, rootRecord?.type === "StripeConnectionError" ? rootRecord.code : null]
    .map((value) => safeDiagnosticString(value, /^[A-Z][A-Z0-9_]{1,39}$/))
    .find(Boolean) ?? null;
  const failureStage = error instanceof StripeCheckoutStageError ? error.failureStage : fallbackStage;
  return { failureStage, stripeErrorType: type, stripeErrorCode: errorCode, httpStatus, requestId, networkErrorCode: networkCode };
}

async function atStage<T>(stage: StripeCheckoutFailureStage, operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) { throw new StripeCheckoutStageError(stage, error); }
}

export type StripeCheckoutInput = {
  customerEmail: string;
  customerId?: string | undefined;
  customerName?: string;
  planName: string;
  monthlyAmountCents: number;
  setupAmountCents: number;
  discountAmountCents: number;
  allowPromotionCodes?: boolean | undefined;
  stripePriceId?: string | null | undefined;
  checkoutAttemptKey?: string | undefined;
  checkoutExpiresAt?: number | undefined;
  currency: string;
  offerId: string;
  customerRecordId: string;
  successUrl: string;
  cancelUrl: string;
};

export class StripeBillingProvider {
  private readonly stripe: Stripe;

  constructor(secretKey: string, stripe?: Stripe) {
    if (!secretKey) throw new Error("STRIPE_SECRET_KEY_REQUIRED");
    this.stripe = stripe ?? new Stripe(secretKey);
  }

  async createCheckout(input: StripeCheckoutInput): Promise<{ id: string; url: string }> {
    const currency = input.currency.toLowerCase();
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [];
    if (input.monthlyAmountCents > 0) {
      if (input.stripePriceId) {
        const price = await atStage("stripe_price_retrieval", () => this.stripe.prices.retrieve(input.stripePriceId!));
        if (!price.active || price.unit_amount !== input.monthlyAmountCents || price.currency !== currency || price.recurring?.interval !== "month") throw new StripeCheckoutStageError("stripe_price_retrieval", new Error("CONFIGURED_STRIPE_PRICE_MISMATCH"));
        lineItems.push({ price: price.id, quantity: 1 });
      } else {
        lineItems.push({ price_data: {
          currency,
          product_data: { name: input.planName },
          unit_amount: input.monthlyAmountCents,
          recurring: { interval: "month" },
        }, quantity: 1 });
      }
    }
    if (input.setupAmountCents > 0) {
      lineItems.push({ price_data: {
        currency,
        product_data: { name: `${input.planName} setup` },
        unit_amount: input.setupAmountCents,
      }, quantity: 1 });
    }
    if (input.monthlyAmountCents <= 0 || lineItems.length === 0) throw new Error("RECURRING_CHECKOUT_TOTAL_MUST_BE_POSITIVE");

    let couponId: string | undefined;
    if (input.discountAmountCents > 0) {
      const discountKey = createHash("sha256").update(`${input.offerId}:${currency}:${input.discountAmountCents}`).digest("hex");
      const stableCouponId = `lmc_${discountKey}`;
      const coupon = await atStage("stripe_coupon_creation", async () => {
        try {
          return await this.stripe.coupons.create({
            id: stableCouponId, amount_off: input.discountAmountCents, currency,
            duration: "once", name: `Offer ${input.offerId}`, metadata: { offer_id: input.offerId },
          }, { idempotencyKey: `commercial-offer-discount:${discountKey}` });
        } catch (error) {
          if (objectValue(error)?.code !== "resource_already_exists") throw error;
          const existing = await this.stripe.coupons.retrieve(stableCouponId);
          if (!existing.valid || existing.amount_off !== input.discountAmountCents || existing.currency !== currency || existing.duration !== "once") throw error;
          return existing;
        }
      });
      couponId = coupon.id;
    }

    const idempotencyKey = input.checkoutAttemptKey ?? input.offerId;
    const metadata = { offer_id: input.offerId, customer_id: input.customerRecordId,
      ...(input.checkoutAttemptKey ? { checkout_attempt_key: input.checkoutAttemptKey } : {}) };
    const session = await atStage("stripe_session_creation", () => this.stripe.checkout.sessions.create({
      mode: "subscription",
      ...(input.customerId ? { customer: input.customerId } : { customer_email: input.customerEmail }),
      line_items: lineItems,
      ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.customerRecordId,
      metadata,
      subscription_data: { metadata },
      allow_promotion_codes: input.discountAmountCents === 0 && input.allowPromotionCodes !== false,
      billing_address_collection: "required",
      ...(input.checkoutExpiresAt !== undefined ? { expires_at: input.checkoutExpiresAt } : {}),
    }, { idempotencyKey: `commercial-offer-checkout:${idempotencyKey}` }));
    if (!session.url) throw new StripeCheckoutStageError("stripe_session_response", new Error("STRIPE_CHECKOUT_URL_MISSING"));
    return { id: session.id, url: session.url };
  }

  async createPortalSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    const portal = await this.stripe.billingPortal.sessions.create({ customer: input.customerId, return_url: input.returnUrl });
    return { url: portal.url };
  }

  async retrieveCheckoutSession(sessionId: string) {
    return await atStage("stripe_session_lookup", () => this.stripe.checkout.sessions.retrieve(sessionId));
  }

  async findCheckoutSession(input: { offerId: string; attemptKey: string | null; from: Date; to?: Date }) {
    return await atStage("stripe_session_lookup", async () => {
      const sessions = this.stripe.checkout.sessions.list({ limit: 100,
        created: { gte: Math.floor(input.from.getTime() / 1000), ...(input.to ? { lte: Math.ceil(input.to.getTime() / 1000) } : {}) },
      });
      let scanned = 0;
      let match: Stripe.Checkout.Session | null = null;
      for await (const session of sessions) {
        if (++scanned > 1_000) throw new Error("STRIPE_CHECKOUT_LOOKUP_LIMIT");
        if (session.metadata?.offer_id !== input.offerId) continue;
        if (input.attemptKey && session.metadata?.checkout_attempt_key !== input.attemptKey) continue;
        if (session.status !== "expired") return session;
        match ??= session;
      }
      return match;
    });
  }

  async expireCheckoutSession(sessionId: string): Promise<void> {
    const session = await this.retrieveCheckoutSession(sessionId);
    if (session.status === "expired") return;
    if (session.status !== "open") throw new Error("STRIPE_CHECKOUT_IS_COMPLETE");
    await atStage("stripe_session_lookup", () => this.stripe.checkout.sessions.expire(sessionId));
  }

  async retrieveCharge(chargeId: string): Promise<{ id: string; customer: string | null; paymentIntentId: string | null }> {
    const charge = await this.stripe.charges.retrieve(chargeId);
    return { id: charge.id, customer: typeof charge.customer === "string" ? charge.customer : charge.customer?.id ?? null, paymentIntentId: typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id ?? null };
  }

  constructEvent(rawBody: string, signature: string, webhookSecret: string): Stripe.Event {
    return this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }
}
