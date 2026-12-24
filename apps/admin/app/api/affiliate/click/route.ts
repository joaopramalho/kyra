import { NextResponse } from "next/server";

import { recordAffiliateClick } from "@lobbystack/domain";
import { asApiResponse, readJson } from "@/lib/api-helpers";
import { affiliateProgramEnabled } from "@/lib/affiliate-program";
import { createDomainContext } from "@/lib/domain-context";
import { enforceApiRateLimit } from "@/lib/public-api/rate-limit";
import { requestIpHash } from "@/lib/widget-keys";

export async function POST(request: Request) {
  if (!affiliateProgramEnabled()) return NextResponse.json({ error: "Not found." }, { status: 404 });
  try {
    const rate = await enforceApiRateLimit(`affiliate-click:${requestIpHash(request) ?? "unattributable"}`, undefined, 30);
    if (!rate.allowed) return NextResponse.json({ error: "Try again shortly." }, { status: rate.reason === "limited" ? 429 : 503 });
    const parsed = await readJson(request);
    const body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    if (typeof body.referralCode !== "string") return NextResponse.json({ error: "A referralCode is required." }, { status: 400 });
    const recorded = await recordAffiliateClick(createDomainContext(), {
      referralCode: body.referralCode,
      ...(typeof body.visitorId === "string" ? { visitorId: body.visitorId.slice(0, 100) } : {}),
      ...(typeof body.sourceUrl === "string" ? { sourceUrl: body.sourceUrl } : {}),
    });
    return NextResponse.json({ recorded });
  } catch (error) {
    return asApiResponse(error);
  }
}
