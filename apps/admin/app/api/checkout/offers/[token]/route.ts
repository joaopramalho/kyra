import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { commercialCustomers, commercialOffers, withBusinessTransaction } from "@lobbystack/db";
import { commercialBuyersByEmail, commercialReferralByEmail, lockCommercialBuyerEmail } from "@lobbystack/domain";
import { StripeBillingProvider, StripeCheckoutPricingError, stripeCheckoutAmountDue, type StripeCheckoutFailureStage } from "@lobbystack/providers";
import { getAppDatabase, readJson } from "@/lib/api-helpers";
import { checkoutDigest, CheckoutUnavailable, claimCheckoutAttempt, continueCheckoutAttempt, getCheckoutOfferState } from "@/lib/commercial-checkout-attempt";
import { enforceApiRateLimit } from "@/lib/public-api/rate-limit";
import { requestIpHash } from "@/lib/widget-keys";
import { checkoutFailureResponse, stripeCommercialConfig } from "@/lib/stripe-commercial";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ token: string }> };
const validToken = (token: string) => /^[A-Za-z0-9_-]{40,60}$/.test(token);
const unavailable = () => NextResponse.json({ status: "unavailable" }, { status: 404 });

async function rateLimit(request: Request) {
  const rate = await enforceApiRateLimit(requestIpHash(request) ?? "unattributable");
  if ("reason" in rate && rate.reason === "unavailable") return NextResponse.json({ status: "temporary_error" }, { status: 503 });
  if (!rate.allowed) return NextResponse.json({ status: "rate_limited" }, { status: 429 });
  return null;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    if (!stripeCommercialConfig()) return NextResponse.json({ status: "temporary_error" }, { status: 503 });
    const limited = await rateLimit(request);
    if (limited) return limited;
    const { token } = await context.params;
    if (!validToken(token)) return unavailable();
    const offer = await withBusinessTransaction(getAppDatabase().db, { actorType: "system" }, async (tx) =>
      (await tx.select().from(commercialOffers).where(eq(commercialOffers.tokenHash, checkoutDigest(token))).limit(1))[0]);
    if (!offer) return unavailable();
    const status = getCheckoutOfferState(offer);
    if (status === "unavailable") return unavailable();
    if (status === "expired" || status === "revoked") return NextResponse.json({ status }, { status: 410 });
    const { planName, monthlyAmountCents, setupAmountCents, discountAmountCents, currency } = offer.checkoutAttempt ?? offer;
    return NextResponse.json({ status, planName, monthlyAmountCents, setupAmountCents, discountAmountCents,
      amountDueTodayCents: status === "paid" ? monthlyAmountCents + setupAmountCents - discountAmountCents
        : stripeCheckoutAmountDue({ monthlyAmountCents, setupAmountCents, discountAmountCents, currency }),
      currency, expiresAt: offer.expiresAt, canResume: Boolean(offer.checkoutAttemptKey && !offer.checkoutFailedAt) });
  } catch (error) {
    if (error instanceof StripeCheckoutPricingError) return NextResponse.json({ status: error.code }, { status: 422 });
    return NextResponse.json({ status: "temporary_error" }, { status: 503 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  const correlationId = randomUUID();
  let offerId: string | undefined;
  let stage: StripeCheckoutFailureStage = "checkout_rate_limit";
  try {
    const limited = await rateLimit(request);
    if (limited) return limited;
    stage = "checkout_configuration";
    const config = stripeCommercialConfig();
    if (!config) return NextResponse.json({ status: "temporary_error" }, { status: 503 });
    const { token } = await context.params;
    if (!validToken(token)) return unavailable();

    stage = "checkout_customer_validation";
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ status: "invalid_details" }, { status: 400 });
    const input = body as Record<string, unknown>;
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const invalidDetails = !name || name.length > 180 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    const db = getAppDatabase().db;
    const now = new Date();
    stage = "checkout_offer_claim";
    const claimed = await withBusinessTransaction(db, { actorType: "system" }, async (tx) => {
      const [offer] = await tx.select().from(commercialOffers).where(eq(commercialOffers.tokenHash, checkoutDigest(token))).for("update").limit(1);
      if (!offer) throw new CheckoutUnavailable("unavailable");
      offerId = offer.id;
      const [customer] = await tx.select().from(commercialCustomers).where(eq(commercialCustomers.id, offer.customerId)).for("update").limit(1);
      if (!customer) throw new CheckoutUnavailable("unavailable");
      if (invalidDetails && !(offer.checkoutAttemptKey && customer.email)) return null;
      if (!customer.email) {
        await lockCommercialBuyerEmail(tx, email);
        if ((await commercialBuyersByEmail(tx, email)).length || await commercialReferralByEmail(tx, email)) {
          throw new CheckoutUnavailable("unavailable");
        }
      }
      const details = { email: customer.email || email, stripeCustomerId: customer.stripeCustomerId };
      const attempt = await claimCheckoutAttempt(tx, offer, details, config, now);
      if (attempt.checkoutAttemptKey !== offer.checkoutAttemptKey && (!customer.email || !customer.name)) {
        await tx.update(commercialCustomers).set({ name: customer.name || name, email: details.email, updatedAt: now })
          .where(eq(commercialCustomers.id, customer.id));
      }
      return { attempt, details };
    });

    if (!claimed) return NextResponse.json({ status: "invalid_details" }, { status: 400 });
    stage = "stripe_client_initialization";
    const provider = new StripeBillingProvider(config.secretKey);
    stage = "checkout_offer_persist";
    const checkout = await continueCheckoutAttempt({
      db, offer: claimed.attempt, provider, config, now, legacyConfirmation: token,
      cancelPath: `/checkout/${encodeURIComponent(token)}?canceled=1`,
      replace: (tx, offer, time) => claimCheckoutAttempt(tx, offer, claimed.details, config, time),
    });
    return NextResponse.json(checkout);
  } catch (error) {
    if (error instanceof CheckoutUnavailable) return NextResponse.json({ status: error.reason }, { status: 409 });
    if (error instanceof Response && error.status === 400) return NextResponse.json({ status: "invalid_details" }, { status: 400 });
    return checkoutFailureResponse(error, { event: "commercial.checkout.failed", correlationId, offerId, stage });
  }
}
