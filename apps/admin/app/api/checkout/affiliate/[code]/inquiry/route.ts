import { NextResponse } from "next/server";

import { commercialReferralSubmissionSchema } from "@lobbystack/contracts";
import { withBusinessTransaction } from "@lobbystack/db";
import { pricingAffiliateForCode, submitCommercialReferral } from "@lobbystack/domain";
import { affiliateProgramEnabled } from "@/lib/affiliate-program";
import { asApiResponse, getAppDatabase, readJson } from "@/lib/api-helpers";
import { enforceApiRateLimit } from "@/lib/public-api/rate-limit";
import { requestIpHash } from "@/lib/widget-keys";

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  if (!affiliateProgramEnabled()) return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const rate = await enforceApiRateLimit(`affiliate-inquiry:${requestIpHash(request) ?? "unattributable"}`, undefined, 8);
    if (!rate.allowed) return NextResponse.json({ error: "Try again shortly." }, { status: rate.reason === "limited" ? 429 : 503 });
    const { code } = await params;
    const input = commercialReferralSubmissionSchema.safeParse(await readJson(request));
    if (!input.success) return NextResponse.json({ error: "Complete the business contact and usage fields." }, { status: 400 });
    await withBusinessTransaction(getAppDatabase().db, { actorType: "system" }, async (tx) => {
      await submitCommercialReferral(tx, await pricingAffiliateForCode(tx, code), input.data);
    });
    return NextResponse.json({ accepted: true }, { status: 202 });
  } catch (error) {
    return asApiResponse(error);
  }
}
