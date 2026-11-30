import { createHash, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";

import { commercialOffers, withBusinessTransaction, type CommercialCheckoutAttempt, type Database, type DatabaseTransaction } from "@lobbystack/db";
import { checkoutSessionExpiresAt, stripeCheckoutAmountDue, type StripeBillingProvider } from "@lobbystack/providers";

import type { StripeCommercialConfig } from "./stripe-commercial";

export type CheckoutOffer = typeof commercialOffers.$inferSelect;
type CheckoutCustomer = { email: string; stripeCustomerId: string | null };
type CheckoutResult = { status: "checkout"; checkoutUrl: string } | { status: "verifying"; confirmation: string; legacy?: boolean };
type ExistingAttempt = Pick<CheckoutOffer, "id" | "createdAt" | "status" | "checkoutAttemptKey" | "checkoutAttemptStartedAt" | "checkoutAttempt" | "checkoutSessionId" | "checkoutUrl">;

const STRIPE_MINIMUM_EXPIRY_SECONDS = 30 * 60 + 60;
const CHECKOUT_RECOVERY_GRACE_MS = 60_000;
export const checkoutDigest = (value: string) => createHash("sha256").update(value).digest("hex");
const confirmationToken = (key: string) => createHash("sha256").update(`lmc-checkout-confirmation:${key}`).digest("base64url");

export class CheckoutUnavailable extends Error {
  constructor(readonly reason: "expired" | "revoked" | "paid" | "unavailable" | "in_progress") {
    super(reason);
  }
}

export function commercialStripeMode(secretKey: string) {
  return /^(sk|rk)_live_/.test(secretKey) ? "live" : "test";
}

export function getCheckoutOfferState(offer: Pick<CheckoutOffer, "status" | "expiresAt">, now = new Date()) {
  if (offer.status === "paid" || offer.status === "revoked") return offer.status;
  if (offer.status === "expired" || (offer.expiresAt && offer.expiresAt <= now)) return "expired";
  if (offer.status === "open" || offer.status === "checkout_pending") return offer.status;
  return "unavailable";
}

export const clearCheckoutAttempt = {
  checkoutAttemptKey: null, checkoutAttemptStartedAt: null, checkoutAttempt: null, checkoutConfirmationHash: null,
  checkoutSessionId: null, checkoutUrl: null, checkoutFailedAt: null,
} as const;

/** Called with the offer row locked. An existing attempt owns its Stripe inputs until it has a terminal outcome. */
export async function claimCheckoutAttempt(tx: DatabaseTransaction, offer: CheckoutOffer, customer: CheckoutCustomer, config: StripeCommercialConfig, now: Date, affiliateCode: string | null = null) {
  const state = getCheckoutOfferState(offer, now);
  if (state !== "open" && state !== "checkout_pending") throw new CheckoutUnavailable(state);
  if (offer.checkoutAttemptKey || offer.checkoutSessionId || (offer.submissionKey && (!affiliateCode || offer.status === "checkout_pending"))) return offer;
  stripeCheckoutAmountDue(offer);
  const expiresAt = checkoutSessionExpiresAt(now, offer.expiresAt);
  if (expiresAt - Math.ceil(now.getTime() / 1000) < STRIPE_MINIMUM_EXPIRY_SECONDS) throw new CheckoutUnavailable("expired");

  const key = randomUUID();
  const attempt: CommercialCheckoutAttempt = {
    origin: config.appBaseUrl,
    customerId: customer.stripeCustomerId,
    customerEmail: customer.email,
    planName: offer.planName,
    monthlyAmountCents: offer.monthlyAmountCents,
    setupAmountCents: offer.setupAmountCents,
    discountAmountCents: offer.discountAmountCents,
    allowPromotionCodes: offer.allowPromotionCodes,
    stripePriceId: offer.stripePriceId,
    currency: offer.currency,
    expiresAt,
    stripeMode: commercialStripeMode(config.secretKey),
    affiliateCode,
  };
  const [claimed] = await tx.update(commercialOffers).set({
    status: "checkout_pending", checkoutAttemptKey: key, checkoutAttemptStartedAt: now, checkoutAttempt: attempt,
    checkoutConfirmationHash: checkoutDigest(confirmationToken(key)), updatedAt: now,
  }).where(eq(commercialOffers.id, offer.id)).returning();
  return claimed!;
}

function attemptWhere(offer: ExistingAttempt) {
  return and(eq(commercialOffers.id, offer.id), eq(commercialOffers.status, offer.status),
    offer.checkoutAttemptKey ? eq(commercialOffers.checkoutAttemptKey, offer.checkoutAttemptKey) : isNull(commercialOffers.checkoutAttemptKey),
    offer.checkoutSessionId ? eq(commercialOffers.checkoutSessionId, offer.checkoutSessionId) : isNull(commercialOffers.checkoutSessionId));
}

/** Reuse a persisted session or confirm its terminal status before making a different Stripe attempt. */
export async function continueCheckoutAttempt(input: {
  db: Database;
  offer: CheckoutOffer;
  provider: Pick<StripeBillingProvider, "retrieveCheckoutSession" | "findCheckoutSession" | "createCheckout">;
  config: StripeCommercialConfig;
  cancelPath: string;
  legacyConfirmation?: string;
  now: Date;
  replace: (tx: DatabaseTransaction, offer: CheckoutOffer, now: Date) => Promise<CheckoutOffer>;
}): Promise<CheckoutResult> {
  const { db, provider, config, cancelPath, legacyConfirmation, now } = input;
  let offer = input.offer;
  const attempt = offer.checkoutAttempt;
  if (attempt && attempt.stripeMode !== commercialStripeMode(config.secretKey)) throw new CheckoutUnavailable("in_progress");

  if (!attempt && !offer.checkoutSessionId && now.getTime() - offer.updatedAt.getTime() < 25 * 60 * 60_000) {
    throw new CheckoutUnavailable("in_progress");
  }
  const session = offer.checkoutFailedAt ? null : offer.checkoutSessionId
    ? await provider.retrieveCheckoutSession(offer.checkoutSessionId)
    : !attempt || now.getTime() >= attempt.expiresAt * 1000 + CHECKOUT_RECOVERY_GRACE_MS
      ? await provider.findCheckoutSession({
        offerId: offer.id, attemptKey: offer.checkoutAttemptKey, from: offer.checkoutAttemptStartedAt ?? offer.createdAt,
        ...(attempt ? { to: new Date(attempt.expiresAt * 1000) } : {}),
      })
      : null;

  if (session && session.status !== "expired") {
    if (session.status === "open" && session.url) return { status: "checkout", checkoutUrl: session.url };
    const confirmation = offer.checkoutAttemptKey ? confirmationToken(offer.checkoutAttemptKey) : legacyConfirmation;
    if (session.status === "complete" && confirmation) return { status: "verifying", confirmation, legacy: !offer.checkoutAttemptKey };
    throw new CheckoutUnavailable("in_progress");
  }

  if (offer.checkoutFailedAt || session?.status === "expired" || !attempt || now.getTime() >= attempt.expiresAt * 1000 + CHECKOUT_RECOVERY_GRACE_MS) {
    offer = await withBusinessTransaction(db, { actorType: "system" }, async (tx) => {
      const [locked] = await tx.select().from(commercialOffers).where(attemptWhere(offer)).for("update").limit(1);
      if (!locked) throw new CheckoutUnavailable("in_progress");
      const [reset] = await tx.update(commercialOffers).set({ ...clearCheckoutAttempt, submissionKey: cancelPath ? null : offer.submissionKey, status: "open", updatedAt: now })
        .where(eq(commercialOffers.id, locked.id)).returning();
      return await input.replace(tx, reset!, now);
    });
  }
  const current = offer.checkoutAttempt;
  const key = offer.checkoutAttemptKey;
  if (!current || !key) throw new CheckoutUnavailable("in_progress");
  if (now.getTime() >= current.expiresAt * 1000) throw new CheckoutUnavailable("in_progress");

  const confirmation = confirmationToken(key);
  const cancel = current.affiliateCode ? `/checkout/affiliate/${encodeURIComponent(current.affiliateCode)}?canceled=1` : cancelPath;
  const created = await provider.createCheckout({
    customerEmail: current.customerEmail, customerId: current.customerId ?? undefined,
    planName: current.planName, monthlyAmountCents: current.monthlyAmountCents, setupAmountCents: current.setupAmountCents,
    discountAmountCents: current.discountAmountCents, allowPromotionCodes: current.allowPromotionCodes,
    stripePriceId: current.stripePriceId, currency: current.currency, offerId: offer.id,
    checkoutAttemptKey: key, checkoutExpiresAt: current.expiresAt, customerRecordId: offer.customerId,
    successUrl: `${current.origin}/checkout/success?confirmation=${confirmation}`, cancelUrl: `${current.origin}${cancel}`,
  });
  const [saved] = await withBusinessTransaction(db, { actorType: "system" }, async (tx) => await tx.update(commercialOffers)
    .set({ checkoutSessionId: created.id, checkoutUrl: created.url, updatedAt: new Date() })
    .where(and(eq(commercialOffers.id, offer.id), eq(commercialOffers.checkoutAttemptKey, key), eq(commercialOffers.status, "checkout_pending"),
      isNull(commercialOffers.checkoutSessionId))).returning({ id: commercialOffers.id }));
  // Another request may already have persisted this same idempotent Stripe response.
  if (!saved) {
    const [currentOffer] = await withBusinessTransaction(db, { actorType: "system" }, async (tx) => await tx.select({
      status: commercialOffers.status, sessionId: commercialOffers.checkoutSessionId,
    }).from(commercialOffers).where(and(eq(commercialOffers.id, offer.id), eq(commercialOffers.checkoutAttemptKey, key))).limit(1));
    if (currentOffer?.status === "paid") return { status: "verifying", confirmation };
    if (currentOffer?.status !== "checkout_pending" || currentOffer.sessionId !== created.id) throw new CheckoutUnavailable("in_progress");
  }
  return { status: "checkout", checkoutUrl: created.url };
}
