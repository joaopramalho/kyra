import { NextResponse } from "next/server";

import { commercialPricingInputsSchema, commercialReferralSubmissionSchema } from "@lobbystack/contracts";
import { withBusinessTransaction } from "@lobbystack/db";
import { listAffiliateCommercialReferrals, pricingAffiliateForUser, quoteForAffiliate, submitCommercialReferral } from "@lobbystack/domain";
import { affiliateProgramEnabled } from "@/lib/affiliate-program";
import { asApiResponse, getAppDatabase, readJson, requireApiSession } from "@/lib/api-helpers";
import { enforceApiRateLimit } from "@/lib/public-api/rate-limit";

async function forAffiliate(request: Request, callback: (userId: string) => Promise<NextResponse>) {
  if (!affiliateProgramEnabled()) return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const session = await requireApiSession(request);
    if (request.method !== "GET") {
      const limit = await enforceApiRateLimit(`affiliate-pricing:${session.user.id}`);
      if (!limit.allowed) return NextResponse.json({ error: "Try again shortly." }, { status: limit.reason === "limited" ? 429 : 503 });
    }
    return await callback(session.user.id);
  } catch (error) {
    return asApiResponse(error);
  }
}

export function GET(request: Request) {
  return forAffiliate(request, async (userId) => {
    const referrals = await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId }, (tx) =>
      listAffiliateCommercialReferrals(tx, userId));
    return NextResponse.json({ referrals });
  });
}

export function POST(request: Request) {
  return forAffiliate(request, async (userId) => {
    const input = commercialPricingInputsSchema.safeParse(await readJson(request));
    if (!input.success) return NextResponse.json({ error: "Check the monthly usage and capability selections." }, { status: 400 });
    const quote = await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId }, (tx) =>
      quoteForAffiliate(tx, userId, input.data));
    return NextResponse.json({ quote });
  });
}

export function PUT(request: Request) {
  return forAffiliate(request, async (userId) => {
    const input = commercialReferralSubmissionSchema.safeParse(await readJson(request));
    if (!input.success) return NextResponse.json({ error: "Complete the business contact and usage fields." }, { status: 400 });
    await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId }, async (tx) => {
      await submitCommercialReferral(tx, await pricingAffiliateForUser(tx, userId), input.data);
    });
    // The response does not reveal whether this email belongs to another affiliate or a customer.
    return NextResponse.json({ accepted: true }, { status: 202 });
  });
}
