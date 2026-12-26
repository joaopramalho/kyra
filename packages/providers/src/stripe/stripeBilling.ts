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

export class StripeCheckoutPricingError extends Error {
  readonly status = 400;

  constructor(readonly code: "invalid_discount" | "invalid_checkout_configuration", message: string) {
    super(message);
    this.name = "StripeCheckoutPricingError";
  }
}

const usdMinChargeCents = 50;
const usdMaxChargeCents = 99_999_999;

export function stripeCheckoutAmountDue(input: Pick<StripeCheckoutInput, "monthlyAmountCents" | "setupAmountCents" | "discountAmountCents" | "currency">): number {
  const { monthlyAmountCents: monthly, setupAmountCents: setup, discountAmountCents: discount } = input;
  if (input.currency.toLowerCase() !== "usd") {
    throw new StripeCheckoutPricingError("invalid_checkout_configuration", "Commercial checkout pricing must be in USD.");
  }
  const validCents = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= usdMaxChargeCents;
  if (!validCents(monthly) || monthly < usdMinChargeCents || !validCents(setup)) {
    throw new StripeCheckoutPricingError("invalid_checkout_configuration", "Enter a monthly price of at least $0.50 and a setup fee within Stripe’s USD limits.");
  }
  if (!validCents(discount) || (discount > 0 && monthly + setup - discount < usdMinChargeCents)) {
    throw new StripeCheckoutPricingError("invalid_discount", "Enter a one-time discount that leaves at least $0.50 due today.");
  }
  const amountDue = monthly + setup - discount;
  if (amountDue > usdMaxChargeCents) {
    throw new StripeCheckoutPricingError("invalid_checkout_configuration", "The payment due today exceeds Stripe’s USD charge limit.");
  }
  return amountDue;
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

/** Extracts provider diagnostics without copying response text or request data. */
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
  const rejectedParameter = safeDiagnosticString(rootRecord?.param ?? raw?.param,
    /^(?:id|name|amount_off|currency|duration|discounts|allow_promotion_codes|expires_at|line_items|line_items\[\d{1,2}\](?:\[(?:price|price_data|currency|unit_amount)\]){1,3})$/);
  const networkCode = [nestedCause?.code, detail?.code, objectValue(detail?.cause)?.code, objectValue(raw?.cause)?.code, rootRecord?.type === "StripeConnectionError" ? rootRecord.code : null]
    .map((value) => safeDiagnosticString(value, /^[A-Z][A-Z0-9_]{1,39}$/))
    .find(Boolean) ?? null;
  const failureStage = error instanceof StripeCheckoutStageError ? error.failureStage : fallbackStage;
  const validationMessage = root instanceof StripeCheckoutPricingError
    ? root.message
    : type === "StripeInvalidRequestError" && rejectedParameter
      ? `Stripe rejected the ${rejectedParameter} parameter.` : null;
  return { failureStage, stripeErrorType: type, stripeErrorCode: errorCode, stripeErrorParam: rejectedParameter, httpStatus, requestId, networkErrorCode: networkCode, validationMessage };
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

export type StripeSubscriptionState = { id: string; status: string; customerId: string; metadata: Record<string, string>; invoiceUrl: string | null };

export class StripeBillingProvider {
  private readonly stripe: Stripe;

  constructor(secretKey: string, stripe?: Stripe) {
    if (!secretKey) throw new Error("STRIPE_SECRET_KEY_REQUIRED");
    this.stripe = stripe ?? new Stripe(secretKey);
  }

  async createCheckout(input: StripeCheckoutInput): Promise<{ id: string; url: string }> {
    stripeCheckoutAmountDue(input);
    const currency = input.currency.toLowerCase();
    let recurring: Stripe.Checkout.SessionCreateParams.LineItem;
    const priceId = input.stripePriceId;
    if (priceId) {
      const price = await atStage("stripe_price_retrieval", () => this.stripe.prices.retrieve(priceId));
      if (!price.active || price.unit_amount !== input.monthlyAmountCents || price.currency !== currency || price.recurring?.interval !== "month" || price.recurring.interval_count !== 1) {
        throw new StripeCheckoutStageError("stripe_price_retrieval", new StripeCheckoutPricingError("invalid_checkout_configuration", "The Stripe price must match the offer’s monthly amount and currency."));
      }
      recurring = { price: price.id, quantity: 1 };
    } else {
      recurring = { price_data: {
        currency, product_data: { name: input.planName }, unit_amount: input.monthlyAmountCents, recurring: { interval: "month" },
      }, quantity: 1 };
    }
    const lineItems = [recurring];
    if (input.setupAmountCents > 0) {
      lineItems.push({ price_data: {
        currency,
        product_data: { name: `${input.planName} setup` },
        unit_amount: input.setupAmountCents,
      }, quantity: 1 });
    }
    let couponId: string | undefined;
    if (input.discountAmountCents > 0) {
      const discountKey = createHash("sha256").update(`${input.offerId}:${currency}:${input.discountAmountCents}`).digest("hex");
      const stableCouponId = `lmc_${discountKey}`;
      const coupon = await atStage("stripe_coupon_creation", async () => {
        try {
          // The coupon ID stays stable. A new request key lets the corrected
          // name recover from old requests without changing any session key.
          return await this.stripe.coupons.create({
            id: stableCouponId, amount_off: input.discountAmountCents, currency,
            duration: "once", name: "LMC offer discount", metadata: { offer_id: input.offerId },
          }, { idempotencyKey: `commercial-offer-discount:v2:${discountKey}` });
        } catch (error) {
          if (objectValue(error)?.code !== "resource_already_exists") throw error;
          const existing = await this.stripe.coupons.retrieve(stableCouponId, { expand: ["applies_to"] });
          if (!existing.valid || existing.amount_off !== input.discountAmountCents || existing.currency !== currency || existing.duration !== "once"
            || existing.metadata?.offer_id !== input.offerId || existing.max_redemptions !== null || existing.redeem_by !== null
            || existing.applies_to?.products.length) {
            throw new StripeCheckoutPricingError("invalid_checkout_configuration", "The existing Stripe coupon does not match this offer.");
          }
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
      ...(couponId ? { discounts: [{ coupon: couponId }] } : { allow_promotion_codes: input.allowPromotionCodes !== false }),
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.customerRecordId,
      metadata,
      subscription_data: { metadata },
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

  async retrieveSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    return await this.stripe.subscriptions.retrieve(subscriptionId);
  }

  /**
   * A link for one client's setup fee and monthly plan that stops working after one payment.
   * What is in `metadata` is copied to the checkout and to the subscription, which is how
   * the webhook knows whose payment it is.
   */
  async createTenantPaymentLink(input: { planName: string; setupAmountCents: number; monthlyAmountCents: number; metadata: Record<string, string>; idempotencyKey: string; confirmation: string }): Promise<{ id: string; url: string }> {
    stripeCheckoutAmountDue({ ...input, discountAmountCents: 0, currency: "usd" });
    const monthly = await this.stripe.prices.create({ currency: "usd", unit_amount: input.monthlyAmountCents, recurring: { interval: "month" }, product_data: { name: input.planName }, metadata: input.metadata }, { idempotencyKey: `${input.idempotencyKey}:monthly` });
    const lines = [{ price: monthly.id, quantity: 1 }];
    if (input.setupAmountCents > 0) {
      const setup = await this.stripe.prices.create({ currency: "usd", unit_amount: input.setupAmountCents, product_data: { name: `${input.planName} setup` }, metadata: input.metadata }, { idempotencyKey: `${input.idempotencyKey}:setup` });
      lines.push({ price: setup.id, quantity: 1 });
    }
    const link = await this.stripe.paymentLinks.create({
      line_items: lines,
      restrictions: { completed_sessions: { limit: 1 } },
      metadata: input.metadata,
      subscription_data: { metadata: input.metadata },
      // Stripe's own confirmation page. There is no page of ours to come back to, so none can grant access.
      after_completion: { type: "hosted_confirmation", hosted_confirmation: { custom_message: input.confirmation } },
    }, { idempotencyKey: `${input.idempotencyKey}:link` });
    return { id: link.id, url: link.url };
  }

  /** Closes a link for good. False means it was already paid, or is being paid right now. */
  async retirePaymentLink(paymentLinkId: string): Promise<boolean> {
    // Closed first, so no new checkout can start while the ones already open are checked.
    await this.stripe.paymentLinks.update(paymentLinkId, { active: false });
    for await (const session of this.stripe.checkout.sessions.list({ payment_link: paymentLinkId, limit: 100 })) {
      if (session.status === "complete") return false;
      if (session.status !== "open") continue;
      try { await this.stripe.checkout.sessions.expire(session.id); }
      catch (error) {
        if ((await this.stripe.checkout.sessions.retrieve(session.id)).status === "complete") return false;
        throw error;
      }
    }
    return true;
  }

  /** The subscription as it is now, whatever the event that asked for it said. */
  async retrieveSubscriptionState(subscriptionId: string): Promise<StripeSubscriptionState> {
    // The caller holds a row lock while this runs, so it must not wait long.
    const subscription = await this.stripe.subscriptions.retrieve(subscriptionId, { expand: ["latest_invoice"] }, { timeout: 8_000, maxNetworkRetries: 1 });
    const invoice = subscription.latest_invoice;
    return {
      id: subscription.id, status: subscription.status, metadata: subscription.metadata,
      customerId: typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id,
      invoiceUrl: invoice && typeof invoice !== "string" && invoice.status === "open" ? invoice.hosted_invoice_url ?? null : null,
    };
  }

  /** Current API versions leave payments out of invoice events. */
  async retrieveInvoicePaymentIntentId(invoiceId: string): Promise<string | null> {
    const invoice = await this.stripe.invoices.retrieve(invoiceId, { expand: ["payments"] });
    for (const { payment } of invoice.payments?.data ?? []) {
      if (payment.payment_intent) return typeof payment.payment_intent === "string" ? payment.payment_intent : payment.payment_intent.id;
    }
    return null;
  }

  async retrieveCharge(chargeId: string): Promise<{ id: string; customer: string | null; paymentIntentId: string | null }> {
    const charge = await this.stripe.charges.retrieve(chargeId);
    return { id: charge.id, customer: typeof charge.customer === "string" ? charge.customer : charge.customer?.id ?? null, paymentIntentId: typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id ?? null };
  }

  constructEvent(rawBody: string, signature: string, webhookSecret: string): Stripe.Event {
    return this.stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }
}
