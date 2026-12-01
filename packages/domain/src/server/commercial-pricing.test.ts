import { describe, expect, it } from "vitest";

import { type CommercialPricingInputs, type CommercialPricingSettings } from "@lobbystack/contracts";
import { authorizeReferralPrice } from "./commercial-referrals";
import { affiliatePricingQuote, defaultCommercialPricingSettings, estimateCommercialPricing, validateCommercialPricingMargins } from "./commercial-pricing";

const inputs: CommercialPricingInputs = { leads: 100, inboundCalls: null, callSeconds: null, capabilities: ["voice"], locations: 1, requirements: "" };
const settings: CommercialPricingSettings = {
  ...defaultCommercialPricingSettings,
  costs: {
    openAiVoiceMinute: 0, backendInboundCall: 0, twilioInboundMinute: 0, twilioOutboundMinute: 0,
    twilioTransferMinute: 0, numberPerLocation: 0, recordingMinute: 0, transactionalEmail: 0,
    smsSegment: 0, infrastructure: 100_000_000, support: 0, other: 0, paymentFixed: 0,
  },
  safetyBufferBps: 0, paymentRateBps: 0, setupFeeCents: 0, roundingIncrementCents: 1,
};

describe("commercial pricing", () => {
  it("prices $100 of costs at $400 with $100 commission and 50% remaining contribution", () => {
    const result = estimateCommercialPricing(settings, inputs, { commissionRateBps: 2_500 });
    expect(result).toMatchObject({ minimumMonthlyCents: 40_000, recommendedMonthlyCents: 40_000,
      commissionCents: 10_000, beforeCommissionCents: 30_000, afterCommissionCents: 20_000,
      preMarginBps: 7_500, postMarginBps: 5_000 });
  });

  it("applies processing fees, fixed fees and the stricter post-commission bound", () => {
    const config = { ...settings, paymentRateBps: 300, costs: { ...settings.costs, paymentFixed: 300_000 } };
    const result = estimateCommercialPricing(config, inputs, { commissionRateBps: 3_000 });
    expect(result).toMatchObject({ operatingCents: 10_030, minimumMonthlyCents: 59_000, recommendedMonthlyCents: 59_000 });
  });

  it("retains the stricter pre-commission floor for a lower commission rate", () => {
    const result = estimateCommercialPricing({ ...settings, paymentRateBps: 300 }, inputs,
      { commissionRateBps: 1_000, proposedMonthlyCents: 45_454 });
    expect(result).toMatchObject({ minimumMonthlyCents: 45_455, recommendedMonthlyCents: 45_455, belowPolicy: true });
  });

  it("uses lead conversion and calls per converted lead, while preserving known zero calls", () => {
    const config = { ...settings, leadToCallBps: 4_000, callsPerConvertedLeadHundredths: 150, callSeconds: 90 };
    expect(estimateCommercialPricing(config, { ...inputs, leads: 50 }, { commissionRateBps: 0 }).usage)
      .toMatchObject({ inboundCalls: 30, callSeconds: 90, voiceMinutes: 45, callsEstimated: true });
    expect(estimateCommercialPricing(config, { ...inputs, inboundCalls: 0, callSeconds: 120 }, { commissionRateBps: 0 }).usage)
      .toMatchObject({ inboundCalls: 0, callSeconds: 120, voiceMinutes: 0, callsEstimated: false, durationEstimated: false });
  });

  it("prices modeled provider legs once and rounds the buffered price upwards", () => {
    const config = { ...settings, paymentRateBps: 290, safetyBufferBps: 500, monthlyFloorCents: 95_001, roundingIncrementCents: 500,
      costs: { ...settings.costs, openAiVoiceMinute: 50_000, twilioInboundMinute: 10_000, twilioOutboundMinute: 20_000, twilioTransferMinute: 20_000 } };
    const result = estimateCommercialPricing(config, { ...inputs, inboundCalls: 100, capabilities: ["voice", "outbound", "transfer"] }, { commissionRateBps: 2_500 });
    expect(result.costMicros).toMatchObject({ openAiVoiceMinute: 15_000_000, twilioInboundMinute: 3_300_000,
      twilioOutboundMinute: 600_000, twilioTransferMinute: 600_000 });
    expect(result).toMatchObject({ bufferCents: 598, recommendedMonthlyCents: 95_500, usage: { voiceMinutes: 300, outboundAllowance: 20 } });
  });

  it("fails closed for missing costs, impossible financial policies and unavailable SMS", () => {
    const incomplete = estimateCommercialPricing(defaultCommercialPricingSettings, inputs, { commissionRateBps: 2_500 });
    expect(incomplete).toMatchObject({ recommendedMonthlyCents: null, missing: expect.arrayContaining(["openAiVoiceMinute", "paymentFixed"]) });
    expect(validateCommercialPricingMargins.bind(null, { ...settings, paymentRateBps: 2_500 }, 2_500)).toThrow();
    expect(estimateCommercialPricing(settings, inputs, { commissionRateBps: 6_000 })).toMatchObject({ impossible: true, recommendedMonthlyCents: null });
    expect(estimateCommercialPricing(settings, { ...inputs, capabilities: ["voice", "sms"] }, { commissionRateBps: 2_500 }))
      .toMatchObject({ unavailable: ["sms"], recommendedMonthlyCents: null });
  });

  it("keeps internal data out of the affiliate quote through an explicit allowlist", () => {
    const quote = affiliatePricingQuote(estimateCommercialPricing(settings, inputs, { commissionRateBps: 2_500 }));
    expect(quote).toEqual({ monthlyCents: 40_000, setupCents: 0, includedVoiceMinutes: 105, estimatedInboundCalls: 35,
      callsEstimated: true, durationEstimated: true, potentialMonthlyCommissionCents: 10_000, available: true });
  });

  it("requires documented override and current settings before approving below policy", () => {
    const estimate = estimateCommercialPricing(settings, inputs, { commissionRateBps: 2_500, proposedMonthlyCents: 30_000 });
    const snapshot = { configuration: { version: 4, assumptions: settings }, inputs, estimate, calculatedAt: "2026-12-01T00:00:00Z" };
    const terms = { expectedVersion: 4, includedVoiceMinutes: 105, includedOutboundCalls: 0 };
    expect(() => authorizeReferralPrice(snapshot, terms)).toThrow("justification");
    expect(() => authorizeReferralPrice(snapshot, { ...terms, expectedVersion: 3, overrideReason: "Approved promotion" })).toThrow("Recalculate");
    expect(authorizeReferralPrice(snapshot, { ...terms, overrideReason: "Approved promotion" })).toMatchObject({ overrideReason: "Approved promotion" });
    expect(() => authorizeReferralPrice({ ...snapshot, estimate: { ...estimate, allowanceExceeded: true } }, terms)).toThrow("allowance");
  });
});
