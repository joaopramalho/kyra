import { randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";

import { affiliateProfiles, commercialCustomers, commercialOffers, commercialPlans, commercialReferrals, withBusinessTransaction } from "@lobbystack/db";
import { commercialBuyersByEmail, commercialReferralByEmail, lockCommercialBuyerEmail } from "@lobbystack/domain";
import { StripeBillingProvider } from "@lobbystack/providers";
import { affiliateProgramEnabled } from "@/lib/affiliate-program";
import { getAppDatabase, readJson } from "@/lib/api-helpers";
import { enforceApiRateLimit } from "@/lib/public-api/rate-limit";
import { requestIpHash } from "@/lib/widget-keys";
import { checkoutFailureResponse, stripeCommercialConfig } from "@/lib/stripe-commercial";
import { checkoutDigest, CheckoutUnavailable, claimCheckoutAttempt, continueCheckoutAttempt } from "@/lib/commercial-checkout-attempt";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type RouteContext = { params: Promise<{ code: string }> };
const normalizeCode = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);

async function rateLimit(request: Request) {
  const decision = await enforceApiRateLimit(requestIpHash(request) ?? "unattributable");
  if ("reason" in decision && decision.reason === "unavailable") return NextResponse.json({ error: "Checkout is temporarily unavailable." }, { status: 503 });
  if (!decision.allowed) return NextResponse.json({ error: "Too many checkout attempts. Please try again shortly." }, { status: 429 });
  return null;
}

export async function GET(request: Request, context: RouteContext) {
  const limited = await rateLimit(request);
  if (limited) return limited;
  const checkoutAvailable = Boolean(stripeCommercialConfig());
  const inquiryAvailable = affiliateProgramEnabled();
  if (!checkoutAvailable && !inquiryAvailable) return NextResponse.json({ error: "Referral link is unavailable." }, { status: 404 });
  try {
    const { code: rawCode } = await context.params;
    const code = normalizeCode(rawCode);
    const data = await withBusinessTransaction(getAppDatabase().db, { actorType: "system" }, async (tx) => {
      const affiliate = (await tx.select({ id: affiliateProfiles.id, status: affiliateProfiles.status, commissionRateBps: affiliateProfiles.commissionRateBps }).from(affiliateProfiles).where(eq(affiliateProfiles.referralCode, code)).limit(1))[0];
      if (!affiliate || affiliate.status !== "active") return null;
      const plans = checkoutAvailable ? await tx.select({ slug: commercialPlans.slug, name: commercialPlans.name, description: commercialPlans.description, monthlyAmountCents: commercialPlans.monthlyAmountCents, setupAmountCents: commercialPlans.setupAmountCents, leadAllowance: commercialPlans.leadAllowance, currency: commercialPlans.currency }).from(commercialPlans).where(and(eq(commercialPlans.visible, true), eq(commercialPlans.publiclyAvailable, true), eq(commercialPlans.acceptsAffiliate, true))).orderBy(commercialPlans.monthlyAmountCents) : [];
      return { plans, inquiryAvailable };
    });
    return data ? NextResponse.json(data) : NextResponse.json({ error: "Referral link is unavailable." }, { status: 404 });
  } catch { return NextResponse.json({ error: "Referral offer is temporarily unavailable." }, { status: 503 }); }
}

export async function POST(request: Request, context: RouteContext) {
  const correlationId = randomUUID();
  let offerId: string | undefined;
  try {
    const limited = await rateLimit(request);
    if (limited) return limited;
    const config = stripeCommercialConfig();
    if (!config) return NextResponse.json({ status: "temporary_error" }, { status: 503 });
    const { code: rawCode } = await context.params;
    const code = normalizeCode(rawCode);
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ status: "invalid_details" }, { status: 400 });
    const input = body as Record<string, unknown>;
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const planSlug = typeof input.planSlug === "string" ? input.planSlug.trim().toLowerCase() : "";
    const rawSubmissionKey = typeof input.idempotencyKey === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)
      ? input.idempotencyKey : "";
    const submissionKey = rawSubmissionKey ? checkoutDigest(`${code}:${email}:${planSlug}:${rawSubmissionKey}`) : "";
    if (!name || name.length > 180 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !planSlug || !submissionKey) {
      return NextResponse.json({ status: "invalid_details" }, { status: 400 });
    }
    const db = getAppDatabase().db;
    const now = new Date();
    const claimed = await withBusinessTransaction(db, { actorType: "system" }, async (tx) => {
      // Serialize plan selection and retries for the same referral customer.
      await lockCommercialBuyerEmail(tx, email);
      const [affiliate] = await tx.select().from(affiliateProfiles).where(eq(affiliateProfiles.referralCode, code)).limit(1);
      if (!affiliate || affiliate.status !== "active") throw new CheckoutUnavailable("unavailable");
      const [plan] = await tx.select().from(commercialPlans).where(and(eq(commercialPlans.slug, planSlug),
        eq(commercialPlans.visible, true), eq(commercialPlans.publiclyAvailable, true), eq(commercialPlans.acceptsAffiliate, true))).limit(1);
      if (!plan) throw new CheckoutUnavailable("unavailable");
      const referral = await commercialReferralByEmail(tx, email);
      const buyers = await commercialBuyersByEmail(tx, email);
      let customer = buyers[0];
      if (buyers.length > 1 || (customer && customer.affiliateProfileId !== affiliate.id)
        || (referral && referral.affiliateProfileId !== affiliate.id)) throw new CheckoutUnavailable("unavailable");
      if (customer && customer.onboardingStatus !== "awaiting_payment") throw new CheckoutUnavailable("paid");
      if (!customer) {
        [customer] = await tx.insert(commercialCustomers).values({
          name, email, affiliateProfileId: affiliate.id, commissionRateBps: affiliate.commissionRateBps,
        }).returning();
      }
      if (referral && !referral.customerId) {
        await tx.update(commercialReferrals).set({ customerId: customer!.id, updatedAt: now }).where(eq(commercialReferrals.id, referral.id));
      }
      const details = { email, stripeCustomerId: customer!.stripeCustomerId };
      let [offer] = await tx.select().from(commercialOffers).where(and(eq(commercialOffers.customerId, customer!.id),
        inArray(commercialOffers.status, ["open", "checkout_pending", "paid"])))
        .orderBy(desc(commercialOffers.createdAt)).for("update").limit(1);
      if (offer?.status === "paid") throw new CheckoutUnavailable("paid");
      if (offer && (offer.planName !== plan.name || offer.monthlyAmountCents !== plan.monthlyAmountCents
        || offer.setupAmountCents !== plan.setupAmountCents || offer.currency !== plan.currency)) throw new CheckoutUnavailable("in_progress");
      // An email address alone does not entitle another browser to a Stripe bearer URL.
      if (offer && (!offer.submissionKey || ![submissionKey, rawSubmissionKey].includes(offer.submissionKey))) throw new CheckoutUnavailable("in_progress");
      if (!offer) {
        [offer] = await tx.insert(commercialOffers).values({
          customerId: customer!.id, tokenHash: checkoutDigest(randomBytes(32).toString("base64url")), submissionKey,
          planName: plan.name, monthlyAmountCents: plan.monthlyAmountCents, setupAmountCents: plan.setupAmountCents,
          allowPromotionCodes: plan.allowPromotionCodes, currency: plan.currency, leadAllowance: plan.leadAllowance, stripePriceId: plan.stripePriceId,
        }).returning();
      }
      offerId = offer!.id;
      return { details, offer: await claimCheckoutAttempt(tx, offer!, details, config, now, code) };
    });
    const checkout = await continueCheckoutAttempt({
      db, offer: claimed.offer, provider: new StripeBillingProvider(config.secretKey), config, now, cancelPath: "",
      replace: (tx, offer, time) => claimCheckoutAttempt(tx, offer, claimed.details, config, time, code),
    });
    return NextResponse.json(checkout);
  } catch (error) {
    if (error instanceof CheckoutUnavailable) return NextResponse.json({ status: error.reason }, { status: 409 });
    if (error instanceof Response && error.status === 400) return NextResponse.json({ status: "invalid_details" }, { status: 400 });
    return checkoutFailureResponse(error, { event: "commercial.affiliate_checkout.failed", correlationId, offerId });
  }
}
