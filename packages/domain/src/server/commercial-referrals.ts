import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import {
  commercialPricingInputsSchema, commercialPricingSettingsSchema,
  type CommercialPricingInputs, type CommercialPricingSettings, type CommercialReferralSubmission,
} from "@lobbystack/contracts";
import {
  affiliateProfiles, commercialCommissions, commercialCustomers, commercialOffers, commercialPricingSettings, commercialReferrals,
  platformAdminAuditEvents, type DatabaseTransaction,
} from "@lobbystack/db";

import { normalizeAffiliateReferralCode } from "./affiliates";
import { affiliatePricingQuote, defaultCommercialPricingSettings, estimateCommercialPricing, validateCommercialPricingMargins } from "./commercial-pricing";

export function commercialReferralError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

export const defaultQuoteCommissionRateBps = 2_500;

export async function readCommercialPricingSettings(tx: DatabaseTransaction, lock = false) {
  const query = tx.select().from(commercialPricingSettings).where(eq(commercialPricingSettings.id, 1)).limit(1);
  const [row] = lock ? await query.for("share") : await query;
  return {
    version: row?.version ?? 0,
    assumptions: row ? commercialPricingSettingsSchema.parse(row.assumptions) : defaultCommercialPricingSettings,
  };
}

export async function saveCommercialPricingSettings(tx: DatabaseTransaction, input: {
  actorUserId: string; expectedVersion: number; assumptions: CommercialPricingSettings;
}) {
  // Serialize the first save too, when there is no row to lock.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('commercial-pricing-settings', 0))`);
  const previous = await readCommercialPricingSettings(tx);
  if (previous.version !== input.expectedVersion) throw commercialReferralError(409, "Pricing settings have changed. Refresh and review the latest version.");
  const [highest] = await tx.select({ rate: sql<number>`coalesce(max(${affiliateProfiles.commissionRateBps}), 0)` })
    .from(affiliateProfiles).where(eq(affiliateProfiles.status, "active"));
  validateCommercialPricingMargins(input.assumptions, Math.max(defaultQuoteCommissionRateBps, highest?.rate ?? 0));
  const next = { version: previous.version + 1, assumptions: input.assumptions };
  await tx.insert(commercialPricingSettings).values({ id: 1, ...next }).onConflictDoUpdate({
    target: commercialPricingSettings.id, set: { ...next, updatedAt: new Date() },
  });
  await tx.insert(platformAdminAuditEvents).values({
    actorUserId: input.actorUserId, action: "commercial.pricing.updated", targetType: "commercial_pricing",
    changes: { previous, next }, requestId: randomUUID(),
  });
  return next;
}

export async function pricingAffiliateForUser(tx: DatabaseTransaction, userId: string) {
  const [affiliate] = await tx.select({ id: affiliateProfiles.id, commissionRateBps: affiliateProfiles.commissionRateBps })
    .from(affiliateProfiles).where(and(eq(affiliateProfiles.userId, userId), eq(affiliateProfiles.status, "active"))).limit(1);
  if (!affiliate) throw commercialReferralError(403, "An active affiliate profile is required.");
  return affiliate;
}

export async function pricingAffiliateForCode(tx: DatabaseTransaction, rawCode: string) {
  const code = normalizeAffiliateReferralCode(rawCode);
  const [affiliate] = await tx.select({ id: affiliateProfiles.id, commissionRateBps: affiliateProfiles.commissionRateBps })
    .from(affiliateProfiles).where(and(eq(affiliateProfiles.referralCode, code), eq(affiliateProfiles.status, "active"))).limit(1);
  if (!affiliate) throw commercialReferralError(404, "Referral link is unavailable.");
  return affiliate;
}

/** All new commercial paths take the same lock before assigning an email. */
export async function lockCommercialBuyerEmail(tx: DatabaseTransaction, email: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`commercial-buyer:${email}`}, 0))`);
}

export async function commercialBuyersByEmail(tx: DatabaseTransaction, email: string) {
  return tx.select().from(commercialCustomers).where(sql`lower(btrim(${commercialCustomers.email})) = ${email}`).limit(2);
}

export async function commercialReferralByEmail(tx: DatabaseTransaction, email: string) {
  const [row] = await tx.select().from(commercialReferrals).where(eq(commercialReferrals.email, email)).limit(1);
  return row;
}

type Affiliate = { id: string; commissionRateBps: number };
type EstimateOptions = Omit<Parameters<typeof estimateCommercialPricing>[2], "commissionRateBps">;

async function makeReferralEstimate(tx: DatabaseTransaction, inputs: CommercialPricingInputs, commissionRateBps: number, options?: EstimateOptions, lock = false) {
  const configuration = await readCommercialPricingSettings(tx, lock);
  const estimate = estimateCommercialPricing(configuration.assumptions, inputs, { commissionRateBps, ...options });
  return { configuration, inputs, estimate, calculatedAt: new Date().toISOString() };
}

export async function estimateForCommercialReview(tx: DatabaseTransaction, inputs: CommercialPricingInputs, options?: EstimateOptions & { referralId?: string | undefined }) {
  let rate = defaultQuoteCommissionRateBps;
  if (options?.referralId) {
    const [affiliate] = await tx.select({ rate: affiliateProfiles.commissionRateBps }).from(commercialReferrals)
      .innerJoin(affiliateProfiles, eq(affiliateProfiles.id, commercialReferrals.affiliateProfileId)).where(eq(commercialReferrals.id, options.referralId)).limit(1);
    if (!affiliate) throw commercialReferralError(404, "Referral was not found.");
    rate = affiliate.rate;
  }
  return makeReferralEstimate(tx, inputs, rate, options);
}

export async function quoteForAffiliate(tx: DatabaseTransaction, userId: string, inputs: CommercialPricingInputs) {
  const affiliate = await pricingAffiliateForUser(tx, userId);
  const { estimate } = await makeReferralEstimate(tx, inputs, affiliate.commissionRateBps);
  return affiliatePricingQuote(estimate);
}

export async function submitCommercialReferral(tx: DatabaseTransaction, affiliate: Affiliate, submission: CommercialReferralSubmission) {
  const { details, usage } = submission;
  await lockCommercialBuyerEmail(tx, details.email);
  const referral = await commercialReferralByEmail(tx, details.email);
  if (referral) {
    // Idempotent within an affiliate. A different affiliate never learns who
    // submitted this business or inherits the existing attribution.
    return referral.affiliateProfileId === affiliate.id ? referral.id : null;
  }
  if ((await commercialBuyersByEmail(tx, details.email)).length) return null;
  const snapshot = await makeReferralEstimate(tx, usage, affiliate.commissionRateBps);
  const [created] = await tx.insert(commercialReferrals).values({
    ...details, affiliateProfileId: affiliate.id, estimate: snapshot,
  }).returning({ id: commercialReferrals.id });
  return created!.id;
}

function referralStatus(row: { status: string; buyerStatus: string | null }) {
  if (row.buyerStatus === "paid_awaiting_onboarding" || row.buyerStatus === "onboarded") return "converted";
  return row.status;
}

export async function listAffiliateCommercialReferrals(tx: DatabaseTransaction, userId: string) {
  const affiliate = await pricingAffiliateForUser(tx, userId);
  const rows = await tx.select({
    id: commercialReferrals.id, businessName: commercialReferrals.businessName,
    status: commercialReferrals.status, createdAt: commercialReferrals.createdAt, buyerStatus: commercialCustomers.onboardingStatus,
    monthlyCents: sql<number | null>`(${commercialReferrals.estimate} -> 'estimate' ->> 'recommendedMonthlyCents')::integer`,
    potentialCommissionCents: sql<number | null>`(${commercialReferrals.estimate} -> 'estimate' ->> 'commissionCents')::integer`,
    confirmedCommissionCents: sql<number | null>`(select sum(${commercialCommissions.commissionCents})::integer from ${commercialCommissions}
      where ${commercialCommissions.customerId} = ${commercialReferrals.customerId}
      and ${commercialCommissions.affiliateProfileId} = ${affiliate.id}
      and ${commercialCommissions.status} not in ('voided', 'disputed'))`,
    approvedMonthlyCents: commercialOffers.monthlyAmountCents,
    approvedPotentialCents: sql<number | null>`floor(${commercialOffers.monthlyAmountCents}::numeric * ${commercialCustomers.commissionRateBps} / 10000)::integer`,
  }).from(commercialReferrals).leftJoin(commercialCustomers, eq(commercialCustomers.id, commercialReferrals.customerId))
    .leftJoin(commercialOffers, eq(commercialOffers.id, commercialReferrals.offerId))
    .where(eq(commercialReferrals.affiliateProfileId, affiliate.id)).orderBy(desc(commercialReferrals.createdAt)).limit(100);
  return rows.map((row) => ({
    id: row.id, businessName: row.businessName, status: referralStatus(row), createdAt: row.createdAt,
    monthlyCents: row.approvedMonthlyCents ?? row.monthlyCents,
    potentialCommissionCents: row.approvedPotentialCents ?? row.potentialCommissionCents,
    confirmedCommissionCents: row.confirmedCommissionCents,
  }));
}

export async function listCommercialReferralsForReview(tx: DatabaseTransaction) {
  const settings = await readCommercialPricingSettings(tx);
  const rows = await tx.select({ referral: commercialReferrals, buyerStatus: commercialCustomers.onboardingStatus, tenantId: commercialCustomers.tenantId, referralCode: affiliateProfiles.referralCode })
    .from(commercialReferrals).innerJoin(affiliateProfiles, eq(affiliateProfiles.id, commercialReferrals.affiliateProfileId))
    .leftJoin(commercialCustomers, eq(commercialCustomers.id, commercialReferrals.customerId))
    .orderBy(desc(commercialReferrals.createdAt)).limit(100);
  return { settings, referrals: rows.map(({ referral, buyerStatus, tenantId, referralCode }) => ({
    ...referral, status: referralStatus({ status: referral.status, buyerStatus }), tenantId, referralCode,
  })) };
}

export async function reviewCommercialReferral(tx: DatabaseTransaction, input: {
  id: string; actorUserId: string; status: "under_review" | "offer_sent" | "closed"; usage?: CommercialPricingInputs | undefined;
}) {
  const [referral] = await tx.select().from(commercialReferrals).where(eq(commercialReferrals.id, input.id)).for("update").limit(1);
  if (!referral) throw commercialReferralError(404, "Referral was not found.");
  if (input.status === "offer_sent" && !referral.offerId) throw commercialReferralError(409, "Create the private offer before marking it sent.");
  if (referral.offerId && input.usage) throw commercialReferralError(409, "Usage on an approved offer is preserved.");
  const [buyer] = referral.customerId ? await tx.select({ status: commercialCustomers.onboardingStatus }).from(commercialCustomers)
    .where(eq(commercialCustomers.id, referral.customerId)).limit(1) : [];
  if (buyer && buyer.status !== "awaiting_payment") throw commercialReferralError(409, "This referral has already converted.");
  const [affiliate] = await tx.select({ rate: affiliateProfiles.commissionRateBps }).from(affiliateProfiles).where(eq(affiliateProfiles.id, referral.affiliateProfileId)).limit(1);
  const estimate = input.usage ? await makeReferralEstimate(tx, input.usage, affiliate!.rate) : referral.estimate;
  await tx.update(commercialReferrals).set({ status: input.status, estimate, updatedAt: new Date() }).where(eq(commercialReferrals.id, input.id));
  await tx.insert(platformAdminAuditEvents).values({
    actorUserId: input.actorUserId, action: "commercial.referral.reviewed", targetType: "commercial_referral",
    targetId: input.id, changes: { from: referral.status, status: input.status, usageUpdated: Boolean(input.usage) }, requestId: randomUUID(),
  });
}

export function authorizeReferralPrice(snapshot: Awaited<ReturnType<typeof makeReferralEstimate>>, input: {
  expectedVersion: number; overrideReason?: string; includedVoiceMinutes: number; includedOutboundCalls: number;
}) {
  if (snapshot.configuration.version !== input.expectedVersion) throw commercialReferralError(409, "Pricing settings have changed. Recalculate before approving.");
  const result = snapshot.estimate;
  if (result.recommendedMonthlyCents === null) throw commercialReferralError(422, "Complete the pricing settings and resolve capability warnings before approving an offer.");
  if (result.allowanceExceeded) throw commercialReferralError(422, "The allowance is below modeled usage. Adjust the usage estimate or increase the allowance.");
  const reason = input.overrideReason?.trim();
  if (result.belowPolicy && (!reason || reason.length < 10)) {
    throw commercialReferralError(422, "Approval below policy requires a written justification.");
  }
  return {
    ...snapshot, includedVoiceMinutes: input.includedVoiceMinutes, includedOutboundCalls: input.includedOutboundCalls,
    overrideReason: result.belowPolicy ? reason : undefined,
  };
}

export async function createCommercialReferralOffer(tx: DatabaseTransaction, input: {
  referralId: string; actorUserId: string; offerId: string; tokenHash: string; planName: string;
  monthlyAmountCents: number; setupAmountCents: number; expiresAt: Date | null;
  expectedVersion: number; expectedReferralUpdatedAt: string; overrideReason?: string; includedVoiceMinutes: number; includedOutboundCalls: number;
}) {
  const [candidate] = await tx.select({ email: commercialReferrals.email }).from(commercialReferrals).where(eq(commercialReferrals.id, input.referralId)).limit(1);
  if (!candidate) throw commercialReferralError(404, "Referral was not found.");
  await lockCommercialBuyerEmail(tx, candidate.email);
  const [referral] = await tx.select().from(commercialReferrals).where(eq(commercialReferrals.id, input.referralId)).for("update").limit(1);
  if (!referral || referral.status === "closed" || referral.offerId) throw commercialReferralError(409, "This referral is closed or already has a private offer.");
  if (referral.updatedAt.toISOString() !== input.expectedReferralUpdatedAt) throw commercialReferralError(409, "Referral review changed. Recalculate before approving.");
  const [affiliate] = await tx.select().from(affiliateProfiles).where(eq(affiliateProfiles.id, referral.affiliateProfileId)).for("share").limit(1);
  if (affiliate?.status !== "active") throw commercialReferralError(409, "The referred affiliate must be active.");
  const buyers = await commercialBuyersByEmail(tx, referral.email);
  let customer = buyers[0];
  if (buyers.length > 1 || (customer && (customer.affiliateProfileId !== affiliate.id || customer.onboardingStatus !== "awaiting_payment" || customer.tenantId))) {
    throw commercialReferralError(409, "This email already belongs to a commercial customer. Review their existing attribution.");
  }
  if (customer && (await tx.select({ id: commercialOffers.id }).from(commercialOffers)
    .where(and(eq(commercialOffers.customerId, customer.id), inArray(commercialOffers.status, ["open", "checkout_pending", "paid"]))).limit(1)).length) {
    throw commercialReferralError(409, "This prospect already has an open or paid offer.");
  }
  const inputs = commercialPricingInputsSchema.parse((referral.estimate as { inputs?: unknown }).inputs);
  const commissionRateBps = customer?.commissionRateBps ?? affiliate.commissionRateBps;
  const snapshot = await makeReferralEstimate(tx, inputs, commissionRateBps, {
    proposedMonthlyCents: input.monthlyAmountCents, proposedVoiceMinutes: input.includedVoiceMinutes, proposedOutboundCalls: input.includedOutboundCalls,
  }, true);
  const approval = authorizeReferralPrice(snapshot, input);
  const now = new Date();
  if (!customer) {
    [customer] = await tx.insert(commercialCustomers).values({
      name: referral.businessName, email: referral.email, affiliateProfileId: affiliate.id, commissionRateBps,
      createdBy: input.actorUserId,
    }).returning();
  } else if (customer.commissionRateBps === null) {
    await tx.update(commercialCustomers).set({ commissionRateBps, updatedAt: now }).where(eq(commercialCustomers.id, customer.id));
  }
  const [created] = await tx.insert(commercialOffers).values({
    id: input.offerId, customerId: customer!.id, tokenHash: input.tokenHash, planName: input.planName,
    monthlyAmountCents: input.monthlyAmountCents, setupAmountCents: input.setupAmountCents,
    allowPromotionCodes: false, currency: "usd", leadAllowance: inputs.leads, expiresAt: input.expiresAt,
    createdBy: input.actorUserId,
  }).returning({
    id: commercialOffers.id, customerId: commercialOffers.customerId, planName: commercialOffers.planName,
    monthlyAmountCents: commercialOffers.monthlyAmountCents, setupAmountCents: commercialOffers.setupAmountCents,
    discountAmountCents: commercialOffers.discountAmountCents, expiresAt: commercialOffers.expiresAt,
  });
  await tx.update(commercialReferrals).set({
    customerId: customer!.id, offerId: input.offerId, status: "under_review", updatedAt: now,
    approval: { ...approval, setupAmountCents: input.setupAmountCents, approvedBy: input.actorUserId, approvedAt: now.toISOString() },
  }).where(eq(commercialReferrals.id, referral.id));
  await tx.insert(platformAdminAuditEvents).values({
    actorUserId: input.actorUserId, action: "commercial.referral.offer_approved", targetType: "commercial_offer",
    targetId: input.offerId, changes: {
      referralId: referral.id, customerId: customer!.id, settingsVersion: input.expectedVersion,
      monthlyAmountCents: input.monthlyAmountCents, setupAmountCents: input.setupAmountCents, overrideReason: approval.overrideReason,
    }, requestId: randomUUID(),
  });
  return created!;
}
