import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { commercialCustomers, commercialOffers, withBusinessTransaction } from "@lobbystack/db";
import { getAppDatabase } from "@/lib/api-helpers";
import { checkoutDigest, getCheckoutOfferState } from "@/lib/commercial-checkout-attempt";
import { enforceApiRateLimit } from "@/lib/public-api/rate-limit";
import { requestIpHash } from "@/lib/widget-keys";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const confirmation = query.get("confirmation");
  const legacyOffer = query.get("offer");
  const token = confirmation ?? legacyOffer;
  if (!token || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return NextResponse.json({ status: "unavailable" }, { status: 404 });
  try {
    const rate = await enforceApiRateLimit(requestIpHash(request) ?? "unattributable");
    if (!rate.allowed) return NextResponse.json({ status: "temporary_error" }, { status: "reason" in rate && rate.reason === "unavailable" ? 503 : 429 });
    const result = await withBusinessTransaction(getAppDatabase().db, { actorType: "system" }, async (tx) => {
      const [row] = await tx.select({ status: commercialOffers.status, expiresAt: commercialOffers.expiresAt,
        failedAt: commercialOffers.checkoutFailedAt, onboarding: commercialCustomers.onboardingStatus })
        .from(commercialOffers).innerJoin(commercialCustomers, eq(commercialOffers.customerId, commercialCustomers.id))
        .where(eq(confirmation ? commercialOffers.checkoutConfirmationHash : commercialOffers.tokenHash, checkoutDigest(token))).limit(1);
      if (!row) return "unavailable";
      if (row.status === "paid") return row.onboarding === "paid_awaiting_onboarding" ? "onboarding" : "paid";
      if (row.failedAt) return "incomplete";
      // A checkout completed just before expiration may still await its signed event.
      if (row.status === "checkout_pending") return "pending";
      return getCheckoutOfferState(row) === "open" ? "incomplete" : "unavailable";
    });
    return NextResponse.json({ status: result }, { status: result === "unavailable" ? 404 : 200 });
  } catch {
    return NextResponse.json({ status: "temporary_error" }, { status: 503 });
  }
}
