import { StripeCheckoutStageError, stripeCheckoutFailureDetails, type StripeCheckoutFailureStage } from "@lobbystack/providers";
import { NextResponse } from "next/server";

export type StripeCommercialConfig = { secretKey: string; webhookSecret: string; appBaseUrl: string };

export function checkoutFailureResponse(error: unknown, context: {
  event: string;
  correlationId: string;
  offerId: string | undefined;
  stage?: StripeCheckoutFailureStage;
}): NextResponse {
  const { stage, ...logContext } = context;
  const details = stripeCheckoutFailureDetails(error, stage);
  console.error(JSON.stringify({ ...logContext, ...details }));
  const { stripeErrorCode, stripeErrorType, failureStage } = details;
  const invalidDiscount = stripeErrorCode === "invalid_discount"
    || (failureStage === "stripe_coupon_creation" && details.stripeErrorParam === "amount_off");
  const invalidConfiguration = stripeErrorCode === "invalid_checkout_configuration"
    || (stripeErrorType === "StripeInvalidRequestError" && stripeErrorCode !== "idempotency_key_in_use");
  const status = invalidDiscount ? "invalid_discount"
    : invalidConfiguration ? "invalid_checkout_configuration"
    : error instanceof StripeCheckoutStageError ? "provider_unavailable"
    : "checkout_error";
  return NextResponse.json({ status, reference: context.correlationId }, { status: status === "checkout_error" ? 500 : 502 });
}

/** Keeps the Stripe sales surface closed until its key, webhook and trusted
 * canonical application origin are all configured. */
export function stripeCommercialConfig(environment: Readonly<Record<string, string | undefined>> = process.env): StripeCommercialConfig | null {
  if (environment.STRIPE_BILLING_ENABLED !== "true") return null;
  const secretKey = environment.STRIPE_SECRET_KEY?.trim();
  const webhookSecret = environment.STRIPE_WEBHOOK_SECRET?.trim();
  const appBaseUrl = environment.APP_BASE_URL?.trim().replace(/\/$/, "");
  if (!secretKey || !webhookSecret || !appBaseUrl) return null;
  let parsed: URL;
  try { parsed = new URL(appBaseUrl); } catch { return null; }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return null;
  return { secretKey, webhookSecret, appBaseUrl: parsed.origin };
}
