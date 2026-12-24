import { and, eq, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { billingAccounts, billingCheckoutRequests, commercialCustomers, commercialOffers, commercialSubscriptions, withBusinessTransaction } from "@lobbystack/db";
import { createBillingCheckoutRequest, type BillingCheckoutTarget, type BillingInterval } from "@lobbystack/domain";
import { isPilotMode } from "@lobbystack/shared";
import { asApiResponse, businessIdFromRequest, getAppDatabase, jsonError, readJson, requireApiSession, withOperatorTransaction } from "@/lib/api-helpers";
import { createDomainContext } from "@/lib/domain-context";
import { commercialBillingBlocksPolar } from "@/lib/commercial-billing-policy";

export const dynamic = "force-dynamic";

const targets = ["starter", "pro"] as const;
const intervals = ["monthly", "annual"] as const;

export async function GET(request: Request) {
  try {
    const requestId = new URL(request.url).searchParams.get("requestId");
    if (!requestId) throw jsonError("A requestId is required.");
    return NextResponse.json(await withOperatorTransaction(request, async ({ businessId, tx }) => {
      const row = (await tx.select({ id: billingCheckoutRequests.id, status: billingCheckoutRequests.status, checkoutId: billingCheckoutRequests.checkoutId, checkoutUrl: billingCheckoutRequests.checkoutUrl, error: billingCheckoutRequests.error, target: billingCheckoutRequests.target, billingInterval: billingCheckoutRequests.billingInterval }).from(billingCheckoutRequests).where(and(eq(billingCheckoutRequests.id, requestId), eq(billingCheckoutRequests.businessId, businessId))).limit(1))[0];
      if (!row) throw jsonError("Checkout request not found.", 404);
      const account = (await tx.select({ plan: billingAccounts.plan, interval: billingAccounts.billingInterval, state: billingAccounts.subscriptionState }).from(billingAccounts).where(eq(billingAccounts.businessId, businessId)).limit(1))[0];
      const synced = row.status === "ready" && account?.plan === row.target && account.interval === row.billingInterval && ["active", "trialing"].includes(account.state ?? "");
      return { ...row, synced };
    }, { minimumRole: "business_admin" }));
  } catch (error) {
    return asApiResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requireApiSession(request);
    // Without Polar and its webhook, a payment here would never reach the account.
    if (isPilotMode(process.env) || !process.env.POLAR_ACCESS_TOKEN) return NextResponse.json({ error: "Plan checkout isn't available here. Contact us to change your plan.", code: "checkout_unavailable" }, { status: 409 });
    const body = await readJson(request);
    if (typeof body !== "object" || body === null || Array.isArray(body)) throw jsonError("A checkout request is required.");
    const input = body as Record<string, unknown>;
    const businessId = typeof input.businessId === "string" ? input.businessId : businessIdFromRequest(request);
    if (!businessId) throw jsonError("A businessId is required.");
    if (typeof input.target !== "string" || !targets.includes(input.target as BillingCheckoutTarget)) throw jsonError("target is invalid.");
    if (typeof input.billingInterval !== "string" || !intervals.includes(input.billingInterval as BillingInterval)) throw jsonError("billingInterval is invalid.");
    const scopedUrl = new URL(request.url);
    scopedUrl.searchParams.set("businessId", businessId);
    const authorized = await withOperatorTransaction(new Request(scopedUrl, { headers: request.headers }), async ({ businessId: authorizedBusinessId }) => authorizedBusinessId, { minimumRole: "business_admin" });
    const stripeConflict = await withBusinessTransaction(getAppDatabase().db, { actorType: "system", userId: session.user.id, businessId: authorized }, async (tx) => {
      const customer = (await tx.select({ id: commercialCustomers.id, onboardingStatus: commercialCustomers.onboardingStatus }).from(commercialCustomers).where(eq(commercialCustomers.tenantId, authorized)).limit(1))[0];
      if (!customer) return false;
      const pendingOffer = (await tx.select({ id: commercialOffers.id }).from(commercialOffers).where(and(eq(commercialOffers.customerId, customer.id), or(eq(commercialOffers.status, "open"), eq(commercialOffers.status, "checkout_pending")), sql`(${commercialOffers.expiresAt} IS NULL OR ${commercialOffers.expiresAt} > now())`)).limit(1))[0];
      const activeSubscription = (await tx.select({ id: commercialSubscriptions.id }).from(commercialSubscriptions).where(and(eq(commercialSubscriptions.customerId, customer.id), or(eq(commercialSubscriptions.status, "active"), eq(commercialSubscriptions.status, "trialing"), eq(commercialSubscriptions.status, "past_due"), eq(commercialSubscriptions.status, "incomplete")))).limit(1))[0];
      return commercialBillingBlocksPolar({ onboardingStatus: customer.onboardingStatus, hasOpenOffer: Boolean(pendingOffer), hasChargeableSubscription: Boolean(activeSubscription) });
    });
    if (stripeConflict) return NextResponse.json({ error: "Stripe commercial billing is already linked or has an open offer for this tenant. Resolve that billing flow before starting Polar checkout." }, { status: 409 });
    const requestId = await createBillingCheckoutRequest(createDomainContext(), { userId: session.user.id, businessId, target: input.target as BillingCheckoutTarget, billingInterval: input.billingInterval as BillingInterval });
    return NextResponse.json({ requestId }, { status: 202 });
  } catch (error) {
    return asApiResponse(error);
  }
}
