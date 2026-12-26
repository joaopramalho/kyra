import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { sendTenantCheckout } from "@lobbystack/domain";
import { StripeBillingProvider } from "@lobbystack/providers";

import { asApiResponse, getAppDatabase, jsonError, readJson } from "@/lib/api-helpers";
import { reportServerError } from "@/lib/error-reporting";
import { stripeCommercialConfig } from "@/lib/stripe-commercial";
import { requireSuperAdminSession } from "@/lib/superadmin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const checkoutSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.string().trim().toLowerCase().email().max(320),
  setupAmountCents: z.number().int().min(0).max(10_000_000),
  // Stripe takes no card payment under 50 cents.
  monthlyAmountCents: z.number().int().min(50).max(10_000_000),
}).strict();

/** Creates this client's payment link and emails it to them. */
export async function POST(request: Request, context: { params: Promise<{ tenantId: string }> }) {
  try {
    const session = await requireSuperAdminSession(request.headers);
    const tenantId = z.string().uuid().safeParse((await context.params).tenantId).data;
    if (!tenantId) return jsonError("Client not found.", 404, "not_found");
    const terms = checkoutSchema.parse(await readJson(request));
    const config = stripeCommercialConfig();
    if (!config) return jsonError("Stripe isn't configured yet.", 503, "stripe_not_configured");
    const billing = await sendTenantCheckout({ db: getAppDatabase().db }, new StripeBillingProvider(config.secretKey), { actorUserId: session.user.id, tenantId, ...terms, requestId: randomUUID() });
    return NextResponse.json({ billing });
  } catch (error) {
    if (typeof (error as { type?: unknown }).type === "string" && (error as { type: string }).type.startsWith("Stripe")) {
      await reportServerError(error, { operation: "tenant_checkout" });
      return jsonError("Stripe didn't create the payment link, so nothing was sent. Try again.", 502, "stripe_unavailable");
    }
    return asApiResponse(error);
  }
}
