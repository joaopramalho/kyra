import { z } from "zod";

export const pricingCapabilities = ["voice", "outbound", "transfer", "recording", "email", "sms"] as const;
export type PricingCapability = typeof pricingCapabilities[number];

export const pricingCostKeys = [
  "openAiVoiceMinute", "backendInboundCall", "twilioInboundMinute", "twilioOutboundMinute",
  "twilioTransferMinute", "numberPerLocation", "recordingMinute", "transactionalEmail", "smsSegment",
  "infrastructure", "support", "other", "paymentFixed",
] as const;
export type PricingCostKey = typeof pricingCostKeys[number];

export const commercialMoneyCents = z.number().int().min(0).max(100_000_000);
const basisPoints = z.number().int().min(0).max(10_000);
const positiveInteger = (max: number) => z.number().int().min(1).max(max);

export const commercialPricingSettingsSchema = z.strictObject({
  costs: z.record(z.enum(pricingCostKeys), z.number().int().min(0).max(1_000_000_000_000).nullable()),
  paymentRateBps: basisPoints.nullable(),
  preMarginBps: basisPoints,
  postMarginBps: basisPoints,
  monthlyFloorCents: commercialMoneyCents,
  roundingIncrementCents: commercialMoneyCents.min(1),
  safetyBufferBps: basisPoints,
  setupFeeCents: commercialMoneyCents.nullable(),
  callSeconds: positiveInteger(3_600),
  leadToCallBps: basisPoints,
  callsPerConvertedLeadHundredths: positiveInteger(1_000),
  outboundPer100Inbound: z.number().int().min(0).max(1_000),
  transferPer100Inbound: z.number().int().min(0).max(100),
  outboundCallSeconds: positiveInteger(3_600),
  transferCallSeconds: positiveInteger(3_600),
  emailsPerLeadHundredths: z.number().int().min(0).max(10_000),
  smsSegmentsPerLeadHundredths: z.number().int().min(0).max(10_000),
});

export type CommercialPricingSettings = z.infer<typeof commercialPricingSettingsSchema>;

export const commercialPricingInputsSchema = z.strictObject({
  leads: z.number().int().min(0).max(100_000).nullable(),
  inboundCalls: z.number().int().min(0).max(100_000).nullable(),
  callSeconds: positiveInteger(3_600).nullable(),
  locations: positiveInteger(1_000),
  capabilities: z.array(z.enum(pricingCapabilities)).max(pricingCapabilities.length).transform((values) => [...new Set(values)]),
  requirements: z.string().trim().max(2_000).default(""),
}).refine((input) => input.leads !== null || input.inboundCalls !== null, "Enter estimated monthly leads or inbound calls.");

export type CommercialPricingInputs = z.infer<typeof commercialPricingInputsSchema>;

export const commercialReferralDetailsSchema = z.strictObject({
  businessName: z.string().trim().min(1).max(180),
  contactName: z.string().trim().min(1).max(180),
  email: z.string().trim().toLowerCase().email().max(254),
  phone: z.string().trim().min(7).max(32).regex(/^[+0-9(). -]+$/).refine((value) => value.replace(/\D/g, "").length >= 7, "Enter a business phone number."),
  industry: z.string().trim().min(1).max(120),
});

export const commercialReferralSubmissionSchema = z.strictObject({
  details: commercialReferralDetailsSchema,
  usage: commercialPricingInputsSchema,
});

export type CommercialReferralSubmission = z.infer<typeof commercialReferralSubmissionSchema>;
