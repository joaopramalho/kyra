import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { commercialMoneyCents, commercialPricingInputsSchema, commercialPricingSettingsSchema } from "@lobbystack/contracts";
import { commercialCustomers, commercialReferrals, withBusinessTransaction, type DatabaseTransaction } from "@lobbystack/db";
import { estimateForCommercialReview, listCommercialReferralsForReview, readManagedClientUnitEconomics, readManagedOperationalUsage, reviewCommercialReferral, saveCommercialPricingSettings } from "@lobbystack/domain";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";

const estimateSchema = z.strictObject({
  usage: commercialPricingInputsSchema,
  referralId: z.uuid().optional(),
  proposedMonthlyCents: commercialMoneyCents.optional(),
  proposedVoiceMinutes: commercialMoneyCents.optional(),
  proposedOutboundCalls: commercialMoneyCents.optional(),
});
const settingsSchema = z.strictObject({ expectedVersion: z.number().int().min(0), assumptions: commercialPricingSettingsSchema });
const reviewSchema = z.strictObject({
  id: z.uuid(),
  status: z.enum(["under_review", "offer_sent", "closed"]),
  usage: commercialPricingInputsSchema.optional(),
});

async function forReview(request: Request, callback: (tx: DatabaseTransaction, actorUserId: string) => Promise<unknown>) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const actorUserId = session.user.id;
    return NextResponse.json(await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId: actorUserId },
      (tx) => callback(tx, actorUserId)));
  } catch (error) {
    return asApiResponse(error);
  }
}

async function parse<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const result = schema.safeParse(await readJson(request));
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join(".");
    throw Object.assign(new Error(field ? `Check ${field}. ${issue?.message ?? ""}` : issue?.message ?? "Check the request fields."), { status: 400 });
  }
  return result.data;
}

export async function GET(request: Request) {
  const actualFor = new URL(request.url).searchParams.get("actualFor");
  if (!actualFor) return forReview(request, (tx) => listCommercialReferralsForReview(tx));
  try {
    const session = await requireSuperAdminSession(request.headers);
    const id = z.uuid().safeParse(actualFor);
    if (!id.success) return NextResponse.json({ error: "Referral was not found." }, { status: 404 });
    const db = getAppDatabase().db;
    const actorUserId = session.user.id;
    const [row] = await withBusinessTransaction(db, { actorType: "system", userId: actorUserId }, (tx) =>
      tx.select({ tenantId: commercialCustomers.tenantId }).from(commercialReferrals)
        .innerJoin(commercialCustomers, eq(commercialCustomers.id, commercialReferrals.customerId))
        .where(eq(commercialReferrals.id, id.data)).limit(1));
    if (!row?.tenantId) return NextResponse.json({ actual: null });
    const account = { actorUserId, tenantId: row.tenantId };
    const { months } = await readManagedClientUnitEconomics({ db }, { ...account, months: 1 });
    const month = months[0];
    if (!month) return NextResponse.json({ actual: null });
    const usage = await readManagedOperationalUsage({ db }, { ...account, periodKey: month.monthKey });
    const netRevenue = month.collectedRevenueCents !== null && month.refundCents !== null
      ? month.collectedRevenueCents - month.refundCents : null;
    return NextResponse.json({ actual: {
      monthKey: month.monthKey, calls: usage.usageComplete ? usage.voiceCallsUsed : null,
      voiceMinutes: usage.usageComplete ? Math.ceil(usage.voiceSecondsUsed / 60) : null,
      providerCostCents: month.actualProviderCostUsd === null ? null : Math.round(month.actualProviderCostUsd * 100),
      contributionBps: month.directContributionUsd !== null && netRevenue && netRevenue > 0
        ? Math.round(month.directContributionUsd * 1_000_000 / netRevenue) : null,
    } });
  } catch (error) {
    return asApiResponse(error);
  }
}

export function POST(request: Request) {
  return forReview(request, async (tx) => {
    const { usage, ...options } = await parse(request, estimateSchema);
    return estimateForCommercialReview(tx, usage, options);
  });
}

export function PUT(request: Request) {
  return forReview(request, async (tx, actorUserId) =>
    saveCommercialPricingSettings(tx, { ...await parse(request, settingsSchema), actorUserId }));
}

export function PATCH(request: Request) {
  return forReview(request, async (tx, actorUserId) => {
    await reviewCommercialReferral(tx, { ...await parse(request, reviewSchema), actorUserId });
    return listCommercialReferralsForReview(tx);
  });
}
