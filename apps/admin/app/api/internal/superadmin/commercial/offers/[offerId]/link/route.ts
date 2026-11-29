import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { commercialOffers, platformAdminAuditEvents, withBusinessTransaction } from "@lobbystack/db";
import { StripeBillingProvider } from "@lobbystack/providers";
import { asApiResponse, getAppDatabase } from "@/lib/api-helpers";
import { requireSuperAdminSession } from "@/lib/superadmin";
import { clearCheckoutAttempt } from "@/lib/commercial-checkout-attempt";
import { stripeCommercialConfig } from "@/lib/stripe-commercial";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type RouteContext = { params: Promise<{ offerId: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const { offerId } = await context.params;
    const origin = process.env.APP_BASE_URL?.replace(/\/$/, "");
    if (!origin) throw new Error("APP_BASE_URL is required to issue payment links.");
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const result = await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId: session.user.id }, async (tx) => {
      const [offer] = await tx.select().from(commercialOffers).where(eq(commercialOffers.id, offerId)).for("update").limit(1);
      if (!offer) return "missing";
      if (!["open", "checkout_pending"].includes(offer.status) || (offer.expiresAt && offer.expiresAt <= new Date())) return "unavailable";
      if (!offer.checkoutFailedAt && (offer.checkoutSessionId || offer.checkoutAttemptKey || offer.submissionKey)) {
        if (!offer.checkoutSessionId) return "in_progress";
        const stripe = stripeCommercialConfig();
        if (!stripe) return "unconfigured";
        try { await new StripeBillingProvider(stripe.secretKey).expireCheckoutSession(offer.checkoutSessionId); }
        catch { return "in_progress"; }
      }
      await tx.update(commercialOffers).set({ ...clearCheckoutAttempt, submissionKey: null, tokenHash, status: "open", updatedAt: new Date() }).where(eq(commercialOffers.id, offer.id));
      await tx.insert(platformAdminAuditEvents).values({ actorUserId: session.user.id, action: "commercial.offer.link_rotated", targetType: "commercial_offer", targetId: offer.id, changes: {}, requestId: randomUUID() });
      return "ok";
    });
    if (result === "missing") return NextResponse.json({ error: "Offer not found." }, { status: 404 });
    if (result === "unavailable") return NextResponse.json({ error: "This offer cannot be changed." }, { status: 409 });
    if (result === "in_progress") return NextResponse.json({ error: "An existing Stripe checkout is still being verified. Try again after its status is confirmed." }, { status: 409 });
    if (result === "unconfigured") return NextResponse.json({ error: "Stripe must be configured to close the active checkout." }, { status: 503 });
    return NextResponse.json({ paymentUrl: `${origin}/checkout/${token}` });
  } catch (error) { return asApiResponse(error); }
}
