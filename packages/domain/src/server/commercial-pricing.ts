import {
  type CommercialPricingInputs, type CommercialPricingSettings, type PricingCapability, type PricingCostKey,
  pricingCostKeys,
} from "@lobbystack/contracts";

export const defaultCommercialPricingSettings: CommercialPricingSettings = {
  costs: Object.fromEntries(pricingCostKeys.map((key) => [key, null])) as CommercialPricingSettings["costs"],
  paymentRateBps: null,
  preMarginBps: 7_500,
  postMarginBps: 5_000,
  monthlyFloorCents: 0,
  roundingIncrementCents: 100,
  safetyBufferBps: 1_000,
  setupFeeCents: null,
  callSeconds: 180,
  leadToCallBps: 3_500,
  callsPerConvertedLeadHundredths: 100,
  outboundPer100Inbound: 10,
  transferPer100Inbound: 10,
  outboundCallSeconds: 180,
  transferCallSeconds: 180,
  emailsPerLeadHundredths: 100,
  smsSegmentsPerLeadHundredths: 100,
};

const BPS = 10_000n;
const MICROS_PER_CENT = 10_000n;
const MAX_PRICE_CENTS = 100_000_000;
const ceilDivide = (n: bigint, d: bigint) => (n + d - 1n) / d;
const scaledUp = (quantity: number, multiplier: number, denominator: number) =>
  Number(ceilDivide(BigInt(quantity) * BigInt(multiplier), BigInt(denominator)));

export function validateCommercialPricingMargins(settings: CommercialPricingSettings, commissionRateBps: number) {
  const fee = settings.paymentRateBps ?? 0;
  if (fee + settings.preMarginBps >= Number(BPS) || fee + commissionRateBps + settings.postMarginBps >= Number(BPS)) {
    throw Object.assign(new Error("Processing fees, commission and margin targets leave no room for operating costs."), { status: 422 });
  }
}

export type CommercialPricingEstimate = ReturnType<typeof estimateCommercialPricing>;

export function estimateCommercialPricing(
  settings: CommercialPricingSettings,
  inputs: CommercialPricingInputs,
  options: { commissionRateBps: number; proposedMonthlyCents?: number | undefined; proposedVoiceMinutes?: number | undefined; proposedOutboundCalls?: number | undefined; smsAvailable?: boolean | undefined },
) {
  const commissionRateBps = options.commissionRateBps;
  const has = (capability: PricingCapability) => inputs.capabilities.includes(capability);
  const unavailable: PricingCapability[] = has("sms") && !options.smsAvailable ? ["sms"] : [];
  const voice = has("voice");
  const callSeconds = inputs.callSeconds ?? settings.callSeconds;
  const inboundCalls = voice ? inputs.inboundCalls ?? scaledUp(inputs.leads ?? 0, settings.leadToCallBps * settings.callsPerConvertedLeadHundredths, 1_000_000) : 0;
  const outboundCalls = voice && has("outbound") ? scaledUp(inboundCalls, settings.outboundPer100Inbound, 100) : 0;
  const transfers = voice && has("transfer") ? scaledUp(inboundCalls, settings.transferPer100Inbound, 100) : 0;
  const inboundSeconds = inboundCalls * callSeconds;
  const outboundSeconds = outboundCalls * settings.outboundCallSeconds;
  const transferSeconds = transfers * settings.transferCallSeconds;
  const voiceMinutes = Math.ceil(inboundSeconds / 60);
  const outboundAllowance = outboundCalls + transfers;
  const missing: string[] = [];
  if (!voice) unavailable.push(...(["outbound", "transfer", "recording"] as const).filter(has));
  if (inputs.leads === null && (has("email") || has("sms"))) missing.push("leadsForMessaging");
  if (settings.paymentRateBps === null) missing.push("paymentRateBps");
  if (settings.setupFeeCents === null) missing.push("setupFeeCents");

  // The unit rate is in millionths of a dollar. Round variable units only
  // after multiplication, with exact integer arithmetic throughout.
  const quantities: Record<PricingCostKey, [number, number]> = {
    openAiVoiceMinute: [inboundSeconds, 60],
    backendInboundCall: [inboundCalls, 1],
    twilioInboundMinute: [inboundSeconds + transferSeconds, 60],
    twilioOutboundMinute: [outboundSeconds, 60],
    twilioTransferMinute: [transferSeconds, 60],
    numberPerLocation: [voice ? inputs.locations : 0, 1],
    recordingMinute: [has("recording") ? inboundSeconds : 0, 60],
    transactionalEmail: [has("email") ? scaledUp(inputs.leads ?? 0, settings.emailsPerLeadHundredths, 100) : 0, 1],
    smsSegment: [has("sms") && options.smsAvailable ? scaledUp(inputs.leads ?? 0, settings.smsSegmentsPerLeadHundredths, 100) : 0, 1],
    infrastructure: [1, 1],
    support: [1, 1],
    other: [1, 1],
    paymentFixed: [1, 1],
  };
  const amounts = pricingCostKeys.map((key) => {
    const [quantity, divisor] = quantities[key];
    const rate = settings.costs[key];
    if (quantity > 0 && rate === null) missing.push(key);
    return [key, quantity === 0 || rate === null ? 0n : ceilDivide(BigInt(quantity) * BigInt(rate), BigInt(divisor))] as const;
  });
  const baseMicros = amounts.reduce((sum, [, cost]) => sum + cost, 0n);
  const bufferMicros = ceilDivide(baseMicros * BigInt(settings.safetyBufferBps), BPS);
  const operatingCents = ceilDivide(baseMicros + bufferMicros, MICROS_PER_CENT);
  const feeBps = BigInt(settings.paymentRateBps ?? 0);
  const preRoom = BPS - feeBps - BigInt(settings.preMarginBps);
  const postRoom = BPS - feeBps - BigInt(commissionRateBps) - BigInt(settings.postMarginBps);
  const impossible = preRoom <= 0n || postRoom <= 0n;
  let minimum: bigint | null = null;
  let recommended: bigint | null = null;
  if (!impossible && !missing.length && !unavailable.length) {
    const pre = ceilDivide(operatingCents * BPS, preRoom);
    const post = ceilDivide(operatingCents * BPS, postRoom);
    minimum = pre > post ? pre : post;
    const floor = BigInt(Math.max(1, settings.monthlyFloorCents));
    const increment = BigInt(settings.roundingIncrementCents);
    recommended = ceilDivide(minimum > floor ? minimum : floor, increment) * increment;
  }
  const priceOutOfRange = recommended !== null && recommended > BigInt(MAX_PRICE_CENTS);
  const recommendedMonthlyCents = recommended === null || priceOutOfRange ? null : Number(recommended);
  const proposed = options.proposedMonthlyCents ?? recommendedMonthlyCents;
  const commissionCents = proposed === null ? null : Number(BigInt(proposed) * BigInt(commissionRateBps) / BPS);
  const feeCents = proposed === null ? null : Number(ceilDivide(BigInt(proposed) * feeBps, BPS));
  const beforeCommissionCents = proposed === null || feeCents === null || recommendedMonthlyCents === null ? null : proposed - feeCents - Number(operatingCents);
  const afterCommissionCents = beforeCommissionCents === null || commissionCents === null ? null : beforeCommissionCents - commissionCents;
  // Provider fees can round up to the cent. Use the exact modeled fraction
  // for the margin floor and contributions rounded against LMC for display.
  const belowPolicy = proposed !== null && minimum !== null && (BigInt(proposed) < minimum || proposed < settings.monthlyFloorCents || proposed <= 0);
  const allowanceExceeded = (options.proposedVoiceMinutes !== undefined && options.proposedVoiceMinutes < voiceMinutes)
    || (options.proposedOutboundCalls !== undefined && options.proposedOutboundCalls < outboundAllowance);
  return {
    usage: { leads: inputs.leads, inboundCalls, callSeconds, callsEstimated: voice && inputs.inboundCalls === null, durationEstimated: inputs.callSeconds === null, voiceMinutes, outboundCalls, transfers, outboundAllowance },
    costMicros: Object.fromEntries(amounts.map(([key, cost]) => [key, Number(cost)])) as Record<PricingCostKey, number>,
    bufferCents: Number(ceilDivide(bufferMicros, MICROS_PER_CENT)),
    operatingCents: Number(operatingCents), minimumMonthlyCents: minimum === null || priceOutOfRange ? null : Number(minimum),
    recommendedMonthlyCents, setupFeeCents: settings.setupFeeCents, proposedMonthlyCents: proposed,
    commissionRateBps, commissionCents, processingFeeCents: feeCents, beforeCommissionCents, afterCommissionCents,
    preMarginBps: proposed && beforeCommissionCents !== null ? Math.floor(beforeCommissionCents * Number(BPS) / proposed) : null,
    postMarginBps: proposed && afterCommissionCents !== null ? Math.floor(afterCommissionCents * Number(BPS) / proposed) : null,
    missing, unavailable, impossible, priceOutOfRange, belowPolicy, allowanceExceeded,
  };
}

export function affiliatePricingQuote(estimate: CommercialPricingEstimate) {
  return {
    monthlyCents: estimate.recommendedMonthlyCents,
    setupCents: estimate.setupFeeCents,
    includedVoiceMinutes: estimate.usage.voiceMinutes,
    potentialMonthlyCommissionCents: estimate.commissionCents,
    estimatedInboundCalls: estimate.usage.inboundCalls,
    callsEstimated: estimate.usage.callsEstimated,
    durationEstimated: estimate.usage.durationEstimated,
    available: estimate.recommendedMonthlyCents !== null,
  };
}
