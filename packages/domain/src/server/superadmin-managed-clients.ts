import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, ne, notInArray, sql } from "drizzle-orm";

import { lmcBusinessSettingsSchema, superAdminClientDraftSchema, type SuperAdminClientDraft } from "@lobbystack/contracts";
import {
  businessHours, businessInvitations, businesses, calendarConnections, calls, billingAccounts, commercialCustomers, commercialSubscriptions, lmcJobs, enqueueOutbox,
  lmcMessages, lmcSettings, lmcTenantDrafts, operationalIncidents, platformAdminAuditEvents, platformAdminOperations, receptionistProfiles, superadminOnboardingChecklists, tenantCapabilityOverrides, tenantOperationalLimits,
  services, staff, staffServiceAssignments, tenantBilling, withBusinessTransaction, type Database, type DatabaseTransaction,
} from "@lobbystack/db";
import { defaultAppointmentChangePolicy } from "@lobbystack/shared";
import { requirePlatformAdmin } from "../authz";
import { getUsageStatusInTransaction, periodKeyFor, type UsageStatus } from "./usage";
import { MANAGED_TENANT_CAPABILITIES, type ManagedTenantCapability } from "./tenant-capabilities";
import { createReplyToken } from "./lmc/capabilities";
import { linkPaidCustomerByEmail } from "./commercial-customer-link";

type Context = { db: Database; now?: () => Date };
type OperationResponse = Record<string, unknown>;

export const MANAGED_ONBOARDING_ITEMS = ["paymentConfirmed", "tenantCreated", "ownerInvited", "businessConfigured", "calendarConnected", "phoneAssigned", "voiceEnabled", "inboundCallVerified", "appointmentBookingVerified", "customerReady"] as const;
export type ManagedOnboardingItem = typeof MANAGED_ONBOARDING_ITEMS[number];

export type ManagedOperationalLimits = {
  tenantId: string;
  configured: boolean;
  voiceMinutesLimit: number | null;
  voiceCallCountLimit: number | null;
  maxConcurrentCalls: number | null;
  unlimitedVoiceMinutes: boolean;
  unlimitedVoiceCalls: boolean;
  warningThresholdPercent: number;
  limitBehavior: "warn_only" | "block_new_calls";
};

/** What a new client starts with. Going over warns the operator and callers are still answered. Migration 0113 gave the same to earlier clients. */
export const DEFAULT_CLIENT_LIMITS = {
  voiceMinutesLimit: 500, voiceCallCountLimit: null, maxConcurrentCalls: 3, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: true,
  warningThresholdPercent: 80, limitBehavior: "warn_only",
} as const satisfies Omit<ManagedOperationalLimits, "tenantId" | "configured">;

async function readManagedOperationalDiagnosticsInTransaction(tx: DatabaseTransaction, input: { tenantId: string }) {
  const [business] = await tx.select({ status: businesses.status, voiceEnabled: businesses.lmcVoiceEnabled }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
  if (!business) throw Object.assign(new Error("CLIENT_SETTINGS_NOT_FOUND"), { status: 404, code: "not_found" });
  const [draft] = await tx.select({ ownerEmail: lmcTenantDrafts.ownerEmail }).from(lmcTenantDrafts).where(eq(lmcTenantDrafts.tenantId, input.tenantId)).limit(1);
  const [ownerInvitation] = draft ? await tx.select({ status: businessInvitations.status, expiresAt: businessInvitations.expiresAt, sentAt: businessInvitations.createdAt }).from(businessInvitations).where(and(eq(businessInvitations.businessId, input.tenantId), eq(businessInvitations.normalizedEmail, draft.ownerEmail.toLowerCase()))).orderBy(sql`${businessInvitations.createdAt} desc`).limit(1) : [];
  const recentCalls = await tx.select({ status: calls.status, disposition: calls.disposition, startedAt: calls.startedAt, endedAt: calls.endedAt }).from(calls).where(eq(calls.businessId, input.tenantId)).orderBy(sql`${calls.startedAt} desc`).limit(5);
  const recentFailures = await tx.select({ kind: lmcJobs.kind, status: lmcJobs.status, lastError: lmcJobs.lastError, updatedAt: lmcJobs.updatedAt }).from(lmcJobs).where(and(eq(lmcJobs.tenantId, input.tenantId), eq(lmcJobs.status, "failed"))).orderBy(sql`${lmcJobs.updatedAt} desc`).limit(5);
  const recentEmailDeliveries = await tx.select({ status: lmcMessages.status, updatedAt: lmcMessages.sentAt }).from(lmcMessages).where(and(eq(lmcMessages.tenantId, input.tenantId), eq(lmcMessages.direction, "assistant"))).orderBy(sql`${lmcMessages.createdAt} desc`).limit(5);
  const [stripe] = await tx.select({ customerId: commercialCustomers.id, subscriptionState: commercialSubscriptions.status, plan: commercialSubscriptions.planName })
    .from(commercialCustomers).leftJoin(commercialSubscriptions, eq(commercialSubscriptions.customerId, commercialCustomers.id))
    .where(eq(commercialCustomers.tenantId, input.tenantId))
    .orderBy(sql`case when ${commercialSubscriptions.status} in ('active', 'trialing') then 0 else 1 end`, sql`${commercialSubscriptions.createdAt} desc nulls last`).limit(1);
  const [billing] = stripe ? [{ source: "stripe", subscriptionState: stripe.subscriptionState, plan: stripe.plan }] : await tx.select({ source: billingAccounts.source, subscriptionState: billingAccounts.subscriptionState, plan: billingAccounts.plan }).from(billingAccounts).where(eq(billingAccounts.businessId, input.tenantId)).limit(1);
  return { tenant: { status: business.status, voiceEnabled: business.voiceEnabled }, ownerInvitation: ownerInvitation ? { status: ownerInvitation.status, expiresAt: ownerInvitation.expiresAt, sentAt: ownerInvitation.sentAt } : { status: "unavailable", expiresAt: null, sentAt: null }, recentCalls, recentFailures: recentFailures.map(({ lastError, ...failure }) => ({ ...failure, error: lastError ? "Operational job failed." : null })), recentEmailDeliveries, billing: billing ? { associated: true, source: billing.source, subscriptionState: billing.subscriptionState, plan: billing.plan } : { associated: false, source: null, subscriptionState: null, plan: null }, worker: { status: "unknown" as const, reason: "No worker heartbeat is recorded." } };
}

export async function readManagedOperationalDiagnostics(context: Context, input: { actorUserId: string; tenantId: string }) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await readManagedOperationalDiagnosticsInTransaction(tx, input);
  });
}

async function readManagedOperationalLimitsInTransaction(tx: DatabaseTransaction, input: { tenantId: string }): Promise<ManagedOperationalLimits> {
  const [row] = await tx.select().from(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, input.tenantId)).limit(1);
  return {
    tenantId: input.tenantId, configured: Boolean(row), voiceMinutesLimit: row?.voiceMinutesLimit ?? null,
    voiceCallCountLimit: row?.voiceCallCountLimit ?? null, unlimitedVoiceMinutes: row?.unlimitedVoiceMinutes ?? false,
    maxConcurrentCalls: row?.maxConcurrentCalls ?? null,
    unlimitedVoiceCalls: row?.unlimitedVoiceCalls ?? false, warningThresholdPercent: row?.warningThresholdPercent ?? 80,
    limitBehavior: row?.limitBehavior === "block_new_calls" ? "block_new_calls" : "warn_only",
  };
}

export async function readManagedOperationalLimits(context: Context, input: { actorUserId: string; tenantId: string }): Promise<ManagedOperationalLimits> {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await readManagedOperationalLimitsInTransaction(tx, input);
  });
}

export async function readManagedOperationalUsage(context: Context, input: { actorUserId: string; tenantId: string; periodKey?: string }): Promise<UsageStatus> {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await getUsageStatusInTransaction(tx, { businessId: input.tenantId, ...(input.periodKey ? { periodKey: input.periodKey } : {}) });
  });
}

export async function updateManagedOperationalLimits(context: Context, input: {
  actorUserId: string; tenantId: string; requestId: string; settings: unknown;
}): Promise<ManagedOperationalLimits> {
  const value = input.settings && typeof input.settings === "object" && !Array.isArray(input.settings) ? input.settings as Record<string, unknown> : null;
  const keys = ["voiceMinutesLimit", "voiceCallCountLimit", "maxConcurrentCalls", "unlimitedVoiceMinutes", "unlimitedVoiceCalls", "warningThresholdPercent", "limitBehavior"];
  if (!value || Object.keys(value).length !== keys.length || keys.some((key) => !(key in value))) throw Object.assign(new Error("INVALID_OPERATIONAL_LIMITS"), { status: 400, code: "invalid_request" });
  const validLimit = (limit: unknown) => limit === null || (typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0 && limit <= 10_000_000);
  if (!validLimit(value.voiceMinutesLimit) || !validLimit(value.voiceCallCountLimit)
    || (value.maxConcurrentCalls !== null && (!Number.isSafeInteger(value.maxConcurrentCalls) || Number(value.maxConcurrentCalls) < 1 || Number(value.maxConcurrentCalls) > 1000))
    || typeof value.unlimitedVoiceMinutes !== "boolean" || typeof value.unlimitedVoiceCalls !== "boolean"
    || (value.unlimitedVoiceMinutes && value.voiceMinutesLimit !== null) || (value.unlimitedVoiceCalls && value.voiceCallCountLimit !== null)
    || !Number.isSafeInteger(value.warningThresholdPercent) || Number(value.warningThresholdPercent) < 1 || Number(value.warningThresholdPercent) > 100
    || !["warn_only", "block_new_calls"].includes(String(value.limitBehavior))) {
    throw Object.assign(new Error("Operational limits must use non-negative whole numbers, explicit unlimited settings, a 1–100 warning threshold, and a supported enforcement policy."), { status: 400, code: "invalid_request" });
  }
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [tenant] = await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
    if (!tenant) throw Object.assign(new Error("CLIENT_NOT_FOUND"), { status: 404, code: "not_found" });
    const now = context.now?.() ?? new Date();
    const previous = (await tx.select().from(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, input.tenantId)).limit(1))[0];
    const row = {
      voiceMinutesLimit: value.voiceMinutesLimit as number | null,
      voiceCallCountLimit: value.voiceCallCountLimit as number | null,
      maxConcurrentCalls: value.maxConcurrentCalls as number | null,
      unlimitedVoiceMinutes: value.unlimitedVoiceMinutes as boolean,
      unlimitedVoiceCalls: value.unlimitedVoiceCalls as boolean,
      warningThresholdPercent: value.warningThresholdPercent as number,
      limitBehavior: value.limitBehavior as "warn_only" | "block_new_calls",
    };
    await tx.insert(tenantOperationalLimits).values({ businessId: input.tenantId, ...row, updatedByUserId: input.actorUserId, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: tenantOperationalLimits.businessId, set: { ...row, updatedByUserId: input.actorUserId, updatedAt: now } });
    await audit(tx, { actorUserId: input.actorUserId, action: "client.operational_limits.update", tenantId: input.tenantId, requestId: input.requestId, changes: {
      previous: previous ? { voiceMinutesLimit: previous.voiceMinutesLimit, voiceCallCountLimit: previous.voiceCallCountLimit, maxConcurrentCalls: previous.maxConcurrentCalls, unlimitedVoiceMinutes: previous.unlimitedVoiceMinutes, unlimitedVoiceCalls: previous.unlimitedVoiceCalls, warningThresholdPercent: previous.warningThresholdPercent, limitBehavior: previous.limitBehavior } : null,
      current: row,
    } });
    return { tenantId: input.tenantId, configured: true, ...row };
  });
}

export type ManagedTenantCapabilities = Record<ManagedTenantCapability, { enabled: boolean; overridden: boolean }> & { inbound_voice: { enabled: boolean; overridden: true } };

async function readManagedTenantCapabilitiesInTransaction(tx: DatabaseTransaction, input: { tenantId: string }): Promise<ManagedTenantCapabilities> {
  const [business] = await tx.select({ inboundVoice: businesses.lmcVoiceEnabled }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
  if (!business) throw Object.assign(new Error("CLIENT_NOT_FOUND"), { status: 404, code: "not_found" });
  const [row] = await tx.select({ capabilities: tenantCapabilityOverrides.capabilities }).from(tenantCapabilityOverrides).where(eq(tenantCapabilityOverrides.businessId, input.tenantId)).limit(1);
  return Object.fromEntries([
    ["inbound_voice", { enabled: business.inboundVoice, overridden: true }],
    ...MANAGED_TENANT_CAPABILITIES.map((key) => [key, { enabled: row?.capabilities[key] !== false, overridden: row?.capabilities[key] !== undefined }]),
  ]) as ManagedTenantCapabilities;
}

export async function readManagedTenantCapabilities(context: Context, input: { actorUserId: string; tenantId: string }): Promise<ManagedTenantCapabilities> {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await readManagedTenantCapabilitiesInTransaction(tx, input);
  });
}

export async function updateManagedTenantCapabilities(context: Context, input: { actorUserId: string; tenantId: string; requestId: string; capabilities: unknown }) {
  const candidate = input.capabilities && typeof input.capabilities === "object" && !Array.isArray(input.capabilities) ? input.capabilities as Record<string, unknown> : null;
  const allowed = ["inbound_voice", ...MANAGED_TENANT_CAPABILITIES];
  if (!candidate || Object.keys(candidate).length === 0 || Object.keys(candidate).some((key) => !allowed.includes(key)) || Object.values(candidate).some((value) => value !== null && typeof value !== "boolean") || (candidate.inbound_voice === null)) {
    throw Object.assign(new Error("A valid tenant capability override is required."), { status: 400, code: "invalid_request" });
  }
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [business] = await tx.select({ inboundVoice: businesses.lmcVoiceEnabled }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1).for("update");
    if (!business) throw Object.assign(new Error("CLIENT_NOT_FOUND"), { status: 404, code: "not_found" });
    const [stored] = await tx.select({ capabilities: tenantCapabilityOverrides.capabilities }).from(tenantCapabilityOverrides).where(eq(tenantCapabilityOverrides.businessId, input.tenantId)).limit(1).for("update");
    const previous = stored?.capabilities ?? {};
    const next = { ...previous };
    const changes: Record<string, unknown> = {};
    if (typeof candidate.inbound_voice === "boolean" && candidate.inbound_voice !== business.inboundVoice) {
      await tx.update(businesses).set({ lmcVoiceEnabled: candidate.inbound_voice, updatedAt: context.now?.() ?? new Date() }).where(eq(businesses.id, input.tenantId));
      changes.inbound_voice = { from: business.inboundVoice, to: candidate.inbound_voice };
    }
    for (const capability of MANAGED_TENANT_CAPABILITIES) {
      if (!(capability in candidate)) continue;
      const before = previous[capability] ?? null;
      if (candidate[capability] === null) delete next[capability];
      else next[capability] = candidate[capability] as boolean;
      if (before !== (next[capability] ?? null)) changes[capability] = { from: before, to: next[capability] ?? null };
    }
    if (MANAGED_TENANT_CAPABILITIES.some((key) => key in candidate)) {
      const now = context.now?.() ?? new Date();
      await tx.insert(tenantCapabilityOverrides).values({ businessId: input.tenantId, capabilities: next, updatedByUserId: input.actorUserId, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({ target: tenantCapabilityOverrides.businessId, set: { capabilities: next, updatedByUserId: input.actorUserId, updatedAt: now } });
    }
    if (Object.keys(changes).length) await audit(tx, { actorUserId: input.actorUserId, action: "client.capabilities.update", tenantId: input.tenantId, requestId: input.requestId, changes });
    return { tenantId: input.tenantId, changed: Object.keys(changes).length > 0, changes };
  });
}

async function readManagedOnboardingChecklistInTransaction(tx: DatabaseTransaction, input: { tenantId: string }) {
  const [row] = await tx.select({ items: superadminOnboardingChecklists.items, updatedAt: superadminOnboardingChecklists.updatedAt }).from(superadminOnboardingChecklists).where(eq(superadminOnboardingChecklists.tenantId, input.tenantId)).limit(1);
  return { tenantId: input.tenantId, items: Object.fromEntries(MANAGED_ONBOARDING_ITEMS.map((key) => [key, row?.items[key] === true])), updatedAt: row?.updatedAt ?? null };
}

export async function readManagedOnboardingChecklist(context: Context, input: { actorUserId: string; tenantId: string }) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await readManagedOnboardingChecklistInTransaction(tx, input);
  });
}

export async function updateManagedOnboardingChecklist(context: Context, input: { actorUserId: string; tenantId: string; items: unknown; requestId: string }) {
  const parsed = input.items && typeof input.items === "object" && !Array.isArray(input.items) ? input.items as Record<string, unknown> : null;
  if (!parsed || Object.keys(parsed).some((key) => !(MANAGED_ONBOARDING_ITEMS as readonly string[]).includes(key)) || Object.values(parsed).some((value) => typeof value !== "boolean")) throw Object.assign(new Error("INVALID_ONBOARDING_CHECKLIST"), { status: 400, code: "invalid_request" });
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [tenant] = await tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
    if (!tenant) throw Object.assign(new Error("CLIENT_NOT_FOUND"), { status: 404, code: "not_found" });
    const now = context.now?.() ?? new Date();
    const old = (await tx.select({ items: superadminOnboardingChecklists.items }).from(superadminOnboardingChecklists).where(eq(superadminOnboardingChecklists.tenantId, input.tenantId)).limit(1))[0]?.items ?? {};
    const items = Object.fromEntries(MANAGED_ONBOARDING_ITEMS.map((key) => [key, parsed[key] === undefined ? old[key] === true : parsed[key] === true]));
    await tx.insert(superadminOnboardingChecklists).values({ tenantId: input.tenantId, items, updatedByUserId: input.actorUserId, createdAt: now, updatedAt: now }).onConflictDoUpdate({ target: superadminOnboardingChecklists.tenantId, set: { items, updatedByUserId: input.actorUserId, updatedAt: now } });
    await audit(tx, { actorUserId: input.actorUserId, action: "client.onboarding_checklist.update", tenantId: input.tenantId, changes: { changedItems: MANAGED_ONBOARDING_ITEMS.filter((key) => old[key] !== items[key]) }, requestId: input.requestId });
    return { tenantId: input.tenantId, items, updatedAt: now };
  });
}

function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function previousOperation(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], input: { actorUserId: string; action: string; idempotencyKey: string; hash: string }) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${input.actorUserId}:${input.action}:${input.idempotencyKey}`}, 0))`);
  const [existing] = await tx.select({ requestHash: platformAdminOperations.requestHash, response: platformAdminOperations.response }).from(platformAdminOperations)
    .where(and(eq(platformAdminOperations.actorUserId, input.actorUserId), eq(platformAdminOperations.action, input.action), eq(platformAdminOperations.idempotencyKey, input.idempotencyKey))).limit(1);
  if (existing && existing.requestHash !== input.hash) throw Object.assign(new Error("IDEMPOTENCY_KEY_REUSED"), { status: 409, code: "idempotency_conflict" });
  return existing?.response;
}

async function recordOperation(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], input: { actorUserId: string; action: string; idempotencyKey: string; hash: string; response: OperationResponse }) {
  await tx.insert(platformAdminOperations).values({ actorUserId: input.actorUserId, action: input.action, idempotencyKey: input.idempotencyKey, requestHash: input.hash, response: input.response });
}

async function audit(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], input: { actorUserId: string; action: string; tenantId: string; changes: Record<string, unknown>; requestId: string }) {
  await tx.insert(platformAdminAuditEvents).values({ actorUserId: input.actorUserId, action: input.action, targetType: "business", targetId: input.tenantId, changes: input.changes, requestId: input.requestId });
}

const managedClientGreeting = (name: string) => `Thanks for calling ${name}.`;
const managedClientSummary = (client: { name: string; businessType: string }) => `${client.name} handles ${client.businessType} service requests.`;

/** Two clients can share a business name, so say which field to change instead of failing. */
async function requireFreeSlug<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); }
  catch (error) {
    const cause = typeof error === "object" && error !== null && "cause" in error ? error.cause : error;
    const detail = typeof cause === "object" && cause !== null ? cause as { code?: unknown; constraint?: unknown } : {};
    if (detail.code === "23505" && detail.constraint === "businesses_slug_unique") {
      throw Object.assign(new Error("Another client already uses this internal ID. Change it and save again."), { status: 409, code: "slug_taken" });
    }
    throw error;
  }
}

export async function provisionManagedLmcClient(context: Context, input: { actorUserId: string; idempotencyKey: string; requestId: string; draft: unknown }) {
  return await provisionClient(context, input, superAdminClientDraftSchema.parse(input.draft));
}

/** A client known only by name and email, so a checkout can go out before the details are filled in. It can't be activated until they are. */
export async function provisionClientForCheckout(context: Context, input: { actorUserId: string; idempotencyKey: string; requestId: string; name: string; email: string; blank: SuperAdminClientDraft; senderEmail: string }) {
  const base = input.name.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "client";
  // From the key, so a retry asks for the same client.
  const slug = `${base}-${createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 6)}`;
  return await provisionClient(context, input, { ...input.blank, name: input.name, slug, ownerEmail: input.email, settings: { ...input.blank.settings, ownerEmail: input.email, fromEmail: input.senderEmail } });
}

async function provisionClient(context: Context, input: { actorUserId: string; idempotencyKey: string; requestId: string }, draft: SuperAdminClientDraft) {
  const hash = requestHash(draft);
  const tenantId = randomUUID();
  return await requireFreeSlug(() => withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const previous = await previousOperation(tx, { actorUserId: input.actorUserId, action: "client.create", idempotencyKey: input.idempotencyKey, hash });
    if (previous) return { ...(previous as { tenantId: string; revision: number }), created: false };
    const now = context.now?.() ?? new Date();
    await tx.insert(businesses).values({ id: tenantId, name: draft.name, slug: draft.slug, timezone: draft.timezone, businessType: draft.businessType, status: "draft", onboardingStage: "managed_draft", deploymentMode: "cloud", createdAt: now, updatedAt: now });
    await tx.insert(staff).values({ businessId: tenantId, name: draft.name, timezone: draft.timezone, active: true, createdAt: now, updatedAt: now });
    await tx.insert(receptionistProfiles).values({ businessId: tenantId, greeting: managedClientGreeting(draft.name), tone: "warm and direct", summary: managedClientSummary(draft), bookingPolicy: "Only confirm a booking after availability is checked.", voiceInstructions: "Sound calm, confident, and concise. Escalate urgent requests when policy requires it.", smsInstructions: "Keep replies concise and friendly.", transferMode: "on_request", appointmentChangePolicy: defaultAppointmentChangePolicy, createdAt: now, updatedAt: now });
    await tx.insert(lmcTenantDrafts).values({ tenantId, ownerEmail: draft.ownerEmail, draft, revision: 1, createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId, createdAt: now, updatedAt: now });
    await tx.insert(tenantOperationalLimits).values({ businessId: tenantId, ...DEFAULT_CLIENT_LIMITS, createdAt: now, updatedAt: now });
    await enqueueOutbox(tx, { topic: "snapshot.refresh", businessId: tenantId, aggregateType: "business", aggregateId: tenantId, dedupeKey: `business:${tenantId}:snapshot:draft`, payload: { businessId: tenantId, reason: "managed_draft_created" } });
    await audit(tx, { actorUserId: input.actorUserId, action: "client.create", tenantId, changes: { lifecycle: "draft", ownerEmailChanged: true }, requestId: input.requestId });
    await linkPaidCustomerByEmail(tx, { tenantId, actorUserId: input.actorUserId });
    const response = { tenantId, revision: 1, created: true };
    await recordOperation(tx, { actorUserId: input.actorUserId, action: "client.create", idempotencyKey: input.idempotencyKey, hash, response });
    return response;
  }));
}

/** Slugs the console can write. One created elsewhere may not fit, so it is addressed by ID instead. */
const editableServiceSlug = (service: { id: string; slug: string }) => /^[a-z][a-z0-9-]{0,119}$/.test(service.slug) ? service.slug : `service-${service.id}`;

/**
 * What the receptionist uses right now, in the shape the console edits. Null
 * before the first activation, when only the draft exists.
 */
async function readLiveDraftInTransaction(tx: DatabaseTransaction, tenantId: string, ownerEmail: string) {
  const [settings] = await tx.select({ config: lmcSettings.config }).from(lmcSettings).where(eq(lmcSettings.tenantId, tenantId)).limit(1);
  if (!settings) return null;
  const [business] = await tx.select({ name: businesses.name, slug: businesses.slug, timezone: businesses.timezone, businessType: businesses.businessType }).from(businesses).where(eq(businesses.id, tenantId)).limit(1);
  const catalog = await tx.select({ id: services.id, name: services.name, slug: services.slug, durationMinutes: services.durationMinutes }).from(services)
    .where(and(eq(services.businessId, tenantId), eq(services.active, true))).orderBy(asc(services.createdAt), asc(services.name));
  const hours = await tx.select({ dayOfWeek: businessHours.dayOfWeek, openMinutes: businessHours.openMinutes, closeMinutes: businessHours.closeMinutes }).from(businessHours)
    .where(eq(businessHours.businessId, tenantId)).orderBy(asc(businessHours.dayOfWeek));
  const config = lmcBusinessSettingsSchema.parse(settings.config);
  const parsed = superAdminClientDraftSchema.safeParse({
    ...business, ownerEmail, hours,
    settings: {
      ...config, ownerEmail,
      services: catalog.map((service) => ({
        slug: editableServiceSlug(service), name: service.name, durationMinutes: service.durationMinutes,
        aliases: config.services.find((item) => item.id === service.id)?.aliases ?? [],
      })),
    },
  });
  return { config, draft: parsed.success ? parsed.data : null };
}

/** Only the console writes this column. One created for a checkout has every field, but the details are still empty. */
const storedDraft = (value: unknown): SuperAdminClientDraft => superAdminClientDraftSchema.safeParse(value).data ?? value as SuperAdminClientDraft;

/** Changes whenever anything on the details form does, including edits the owner makes in their own dashboard. */
const draftVersion = (draft: SuperAdminClientDraft) => createHash("sha256").update(JSON.stringify(draft)).digest("hex").slice(0, 32);

async function readManagedLmcDraftInTransaction(tx: DatabaseTransaction, input: { tenantId: string }) {
  const [row] = await tx.select({ draft: lmcTenantDrafts.draft, revision: lmcTenantDrafts.revision, updatedAt: lmcTenantDrafts.updatedAt }).from(lmcTenantDrafts).where(eq(lmcTenantDrafts.tenantId, input.tenantId)).limit(1);
  if (!row) throw Object.assign(new Error("CLIENT_DRAFT_NOT_FOUND"), { status: 404, code: "not_found" });
  const draft = storedDraft(row.draft);
  const live = await readLiveDraftInTransaction(tx, input.tenantId, draft.ownerEmail);
  // The owner can change these in their own dashboard, so show what is live rather than the original draft.
  const shown = live?.draft ?? draft;
  return { tenantId: input.tenantId, draft: shown, version: draftVersion(shown), savedSender: draft.settings.fromEmail, live: live !== null, editable: live === null || live.draft !== null, revision: row.revision, updatedAt: row.updatedAt };
}

export async function readManagedLmcDraft(context: Context, input: { actorUserId: string; tenantId: string }) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    return await readManagedLmcDraftInTransaction(tx, input);
  });
}

async function saveServicesInTransaction(tx: DatabaseTransaction, input: { tenantId: string; staffId: string; services: SuperAdminClientDraft["settings"]["services"]; now: Date }) {
  const existing = await tx.select({ id: services.id, slug: services.slug }).from(services).where(eq(services.businessId, input.tenantId)).for("update");
  const configured: Array<{ id: string; name: string; aliases: string[] }> = [];
  for (const service of input.services) {
    let id = existing.find((row) => editableServiceSlug(row) === service.slug)?.id;
    if (id) {
      await tx.update(services).set({ name: service.name, durationMinutes: service.durationMinutes, active: true, updatedAt: input.now }).where(and(eq(services.id, id), eq(services.businessId, input.tenantId)));
    } else {
      const [saved] = await tx.insert(services).values({ businessId: input.tenantId, name: service.name, slug: service.slug, durationMinutes: service.durationMinutes, active: true, createdAt: input.now, updatedAt: input.now }).returning({ id: services.id });
      id = saved!.id;
    }
    await tx.insert(staffServiceAssignments).values({ businessId: input.tenantId, staffId: input.staffId, serviceId: id }).onConflictDoNothing();
    configured.push({ id, name: service.name, aliases: service.aliases });
  }
  // A service removed here must stop being offered. Keep the row, since past appointments point at it.
  await tx.update(services).set({ active: false, updatedAt: input.now }).where(and(eq(services.businessId, input.tenantId), eq(services.active, true), notInArray(services.id, configured.map((service) => service.id))));
  return configured;
}

async function defaultStaffInTransaction(tx: DatabaseTransaction, tenantId: string) {
  const [member] = await tx.select({ id: staff.id }).from(staff).where(and(eq(staff.businessId, tenantId), eq(staff.active, true))).orderBy(asc(staff.createdAt)).limit(1);
  if (!member) throw Object.assign(new Error("CLIENT_STAFF_REQUIRED"), { status: 409, code: "client_not_ready" });
  return member;
}

async function replaceHoursInTransaction(tx: DatabaseTransaction, input: { tenantId: string; hours: SuperAdminClientDraft["hours"]; now: Date }) {
  await tx.delete(businessHours).where(eq(businessHours.businessId, input.tenantId));
  if (input.hours.length) await tx.insert(businessHours).values(input.hours.map((hours) => ({ ...hours, businessId: input.tenantId, createdAt: input.now, updatedAt: input.now })));
}

/**
 * Saves the client's details. Before the first activation this only stores the
 * draft; afterwards it also changes what the receptionist uses.
 */
export async function updateManagedLmcDraft(context: Context, input: { actorUserId: string; tenantId: string; expectedRevision: number; expectedVersion?: string | undefined; requestId: string; draft: unknown }) {
  const draft = superAdminClientDraftSchema.parse(input.draft);
  return await requireFreeSlug(() => withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    // The owner's own settings page takes the same lock.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${input.tenantId}:lmc-settings`},0))`);
    const [current] = await tx.select({ revision: lmcTenantDrafts.revision, draft: lmcTenantDrafts.draft }).from(lmcTenantDrafts).where(eq(lmcTenantDrafts.tenantId, input.tenantId)).limit(1).for("update");
    if (!current) throw Object.assign(new Error("CLIENT_DRAFT_NOT_FOUND"), { status: 404, code: "not_found" });
    if (current.revision !== input.expectedRevision) throw Object.assign(new Error("Someone else saved this client while you were editing. Reload the page to see the latest version."), { status: 409, code: "revision_conflict" });
    const stored = storedDraft(current.draft);
    const live = await readLiveDraftInTransaction(tx, input.tenantId, stored.ownerEmail);
    if (live && !live.draft) throw Object.assign(new Error("These details can only be changed from the client’s own dashboard."), { status: 409, code: "live_settings_unreadable" });
    const old = live?.draft ?? stored;
    if (input.expectedVersion !== undefined && input.expectedVersion !== draftVersion(old)) throw Object.assign(new Error("This client’s details changed while you were editing. Reload the page to see the latest version."), { status: 409, code: "revision_conflict" });
    const now = context.now?.() ?? new Date();
    const revision = current.revision + 1;
    const changedFields = (["name", "slug", "timezone", "businessType", "ownerEmail", "hours", "settings"] as const).filter((key) => JSON.stringify(old[key]) !== JSON.stringify(draft[key]));
    await tx.update(lmcTenantDrafts).set({ ownerEmail: draft.ownerEmail, draft, revision, updatedByUserId: input.actorUserId, updatedAt: now }).where(eq(lmcTenantDrafts.tenantId, input.tenantId));
    await tx.update(businesses).set({ name: draft.name, slug: draft.slug, timezone: draft.timezone, businessType: draft.businessType, updatedAt: now }).where(eq(businesses.id, input.tenantId));
    if (stored.ownerEmail !== draft.ownerEmail) {
      await tx.update(businessInvitations).set({ status: "revoked", updatedAt: now }).where(and(eq(businessInvitations.businessId, input.tenantId), eq(businessInvitations.role, "business_owner"), eq(businessInvitations.status, "pending"), ne(businessInvitations.normalizedEmail, draft.ownerEmail)));
    }
    if (old.name !== draft.name || old.businessType !== draft.businessType) {
      // Only wording the console wrote itself; anything the owner changed stays.
      await tx.update(receptionistProfiles).set({ greeting: managedClientGreeting(draft.name), updatedAt: now }).where(and(eq(receptionistProfiles.businessId, input.tenantId), eq(receptionistProfiles.greeting, managedClientGreeting(old.name))));
      await tx.update(receptionistProfiles).set({ summary: managedClientSummary(draft), updatedAt: now }).where(and(eq(receptionistProfiles.businessId, input.tenantId), eq(receptionistProfiles.summary, managedClientSummary(old))));
    }
    if (old.timezone !== draft.timezone) await tx.update(staff).set({ timezone: draft.timezone, updatedAt: now }).where(and(eq(staff.businessId, input.tenantId), eq(staff.timezone, old.timezone)));
    if (live) {
      const member = await defaultStaffInTransaction(tx, input.tenantId);
      const configuredServices = await saveServicesInTransaction(tx, { tenantId: input.tenantId, staffId: member.id, services: draft.settings.services, now });
      if (changedFields.includes("hours")) await replaceHoursInTransaction(tx, { tenantId: input.tenantId, hours: draft.hours, now });
      const config = lmcBusinessSettingsSchema.parse({
        ...draft.settings, services: configuredServices,
        // The owner may send notices somewhere else; follow them unless the owner themselves changed.
        ownerEmail: stored.ownerEmail === draft.ownerEmail ? live.config.ownerEmail : draft.ownerEmail,
      });
      await tx.update(lmcSettings).set({ config, updatedAt: now }).where(eq(lmcSettings.tenantId, input.tenantId));
    }
    if (changedFields.length) await enqueueOutbox(tx, { topic: "snapshot.refresh", businessId: input.tenantId, aggregateType: "business", aggregateId: input.tenantId, dedupeKey: `business:${input.tenantId}:snapshot:details:${revision}`, payload: { businessId: input.tenantId, reason: "managed_details_saved" } });
    await audit(tx, { actorUserId: input.actorUserId, action: "client.draft.update", tenantId: input.tenantId, changes: { revision, changedFields, live: live !== null }, requestId: input.requestId });
    if (stored.ownerEmail !== draft.ownerEmail) await linkPaidCustomerByEmail(tx, { tenantId: input.tenantId, actorUserId: input.actorUserId });
    const { version } = await readManagedLmcDraftInTransaction(tx, input);
    return { tenantId: input.tenantId, revision, version, changed: changedFields.length > 0, live: live !== null };
  }));
}

export async function inviteManagedLmcOwner(context: Context, input: { actorUserId: string; tenantId: string; idempotencyKey: string; requestId: string; appBaseUrl: string; resend?: boolean }) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const hash = requestHash({ tenantId: input.tenantId, ...(input.resend ? { resend: true } : {}) });
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const previous = await previousOperation(tx, { actorUserId: input.actorUserId, action: `client.invite:${input.tenantId}`, idempotencyKey: input.idempotencyKey, hash });
    if (previous) return { ...(previous as { tenantId: string; invitationId: string }), created: false };
    const [draft] = await tx.select({ ownerEmail: lmcTenantDrafts.ownerEmail }).from(lmcTenantDrafts).where(eq(lmcTenantDrafts.tenantId, input.tenantId)).limit(1);
    if (!draft) throw Object.assign(new Error("CLIENT_DRAFT_NOT_FOUND"), { status: 404, code: "not_found" });
    const now = context.now?.() ?? new Date();
    const [pending] = await tx.select({ id: businessInvitations.id }).from(businessInvitations).where(and(eq(businessInvitations.businessId, input.tenantId), eq(businessInvitations.normalizedEmail, draft.ownerEmail), eq(businessInvitations.role, "business_owner"), eq(businessInvitations.status, "pending"), gt(businessInvitations.expiresAt, now))).limit(1);
    // Only the hash of a link is stored, so sending it again means a new link. The old one stops working.
    if (pending && input.resend) await tx.update(businessInvitations).set({ status: "revoked", updatedAt: now }).where(eq(businessInvitations.id, pending.id));
    else if (pending) {
      const response = { tenantId: input.tenantId, invitationId: pending.id, created: false };
      await recordOperation(tx, { actorUserId: input.actorUserId, action: `client.invite:${input.tenantId}`, idempotencyKey: input.idempotencyKey, hash, response });
      return response;
    }
    const invitationId = randomUUID();
    await tx.insert(businessInvitations).values({ id: invitationId, businessId: input.tenantId, invitedByUserId: input.actorUserId, email: draft.ownerEmail, normalizedEmail: draft.ownerEmail, role: "business_owner", tokenHash, status: "pending", expiresAt: new Date(now.getTime() + 7 * 86_400_000) });
    const url = new URL("/accept-invite", input.appBaseUrl); url.searchParams.set("token", token);
    await enqueueOutbox(tx, { topic: "email.send", businessId: input.tenantId, aggregateType: "business_invitation", aggregateId: invitationId, dedupeKey: `managed-invitation:${invitationId}:send`, payload: { invitationId, email: draft.ownerEmail, token, template: "invitation", url: url.href } });
    await audit(tx, { actorUserId: input.actorUserId, action: "client.invite", tenantId: input.tenantId, changes: { invitationId, role: "business_owner", resent: Boolean(pending) }, requestId: input.requestId });
    const response = { tenantId: input.tenantId, invitationId, created: true };
    await recordOperation(tx, { actorUserId: input.actorUserId, action: `client.invite:${input.tenantId}`, idempotencyKey: input.idempotencyKey, hash, response });
    return response;
  });
}

export type ManagedClientReadiness = {
  tenantId: string;
  voiceEnabled: boolean;
  status: string;
  onboardingStage: string;
  checks: {
    draft: boolean;
    verifiedOwner: boolean;
    calendarAuthorized: boolean;
    calendarSelected: boolean;
    calendarFresh: boolean;
    senderConfigured: boolean;
    /** True as well for a client that isn't billed through a checkout. */
    paid: boolean;
  };
  calendar: { status: string; account: string; selected: boolean; lastSyncedAt: Date | null; error: string | null } | null;
  canActivate: boolean;
};

type ActivationEnvironment = { senderEmail: string; emailProviderReady: boolean };

async function readinessInTransaction(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  input: { tenantId: string; environment: ActivationEnvironment; lock?: boolean },
): Promise<ManagedClientReadiness & { draft: SuperAdminClientDraft | null; ownerUserId: string | null; connectionId: string | null }> {
  const businessQuery = tx.select({ status: businesses.status, onboardingStage: businesses.onboardingStage, voiceEnabled: businesses.lmcVoiceEnabled }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1);
  const draftQuery = tx.select({ draft: lmcTenantDrafts.draft, ownerEmail: lmcTenantDrafts.ownerEmail }).from(lmcTenantDrafts).where(eq(lmcTenantDrafts.tenantId, input.tenantId)).limit(1);
  const [business] = input.lock ? await businessQuery.for("update") : await businessQuery;
  const [storedDraft] = input.lock ? await draftQuery.for("update") : await draftQuery;
  if (!business || !storedDraft) throw Object.assign(new Error("CLIENT_DRAFT_NOT_FOUND"), { status: 404, code: "not_found" });
  const parsedDraft = superAdminClientDraftSchema.safeParse(storedDraft.draft);
  const ownerResult = await tx.execute<{ user_id: string; email_verified: boolean }>(sql`select user_id,email_verified from app.superadmin_managed_owner(${input.tenantId}::uuid)`);
  const owner = ownerResult.rows[0] ? { userId: ownerResult.rows[0].user_id, verified: ownerResult.rows[0].email_verified } : undefined;
  const [calendar] = owner ? await tx.select({ id: calendarConnections.id, ownerUserId: calendarConnections.ownerUserId, account: calendarConnections.externalAccountId, selectedCalendarId: calendarConnections.selectedCalendarId, status: calendarConnections.status, hasCredentials: sql<boolean>`${calendarConnections.encryptedAccessToken} is not null`, lastSyncedAt: calendarConnections.lastSyncedAt, error: calendarConnections.lastSyncError }).from(calendarConnections)
    .where(and(eq(calendarConnections.businessId, input.tenantId), eq(calendarConnections.ownerUserId, owner.userId), eq(calendarConnections.provider, "google"), ne(calendarConnections.status, "disconnected"))).orderBy(asc(calendarConnections.createdAt)).limit(1) : [];
  const calendarAuthorized = Boolean(calendar?.hasCredentials && calendar.ownerUserId === owner?.userId);
  const calendarSelected = calendarAuthorized && Boolean(calendar?.selectedCalendarId);
  const calendarFresh = calendarSelected && calendar?.status === "connected" && Boolean(calendar.lastSyncedAt && Date.now() - calendar.lastSyncedAt.getTime() <= 24 * 60 * 60 * 1000);
  const [billing] = await tx.select({ status: tenantBilling.status }).from(tenantBilling).where(eq(tenantBilling.businessId, input.tenantId)).limit(1);
  const checks = {
    paid: !billing || billing.status === "active",
    draft: parsedDraft.success,
    verifiedOwner: Boolean(owner?.verified),
    calendarAuthorized,
    calendarSelected,
    calendarFresh,
    senderConfigured: Boolean(parsedDraft.success && input.environment.emailProviderReady && parsedDraft.data.settings.fromEmail.toLowerCase() === input.environment.senderEmail.toLowerCase()),
  };
  return {
    tenantId: input.tenantId,
    voiceEnabled: business.voiceEnabled,
    status: business.status,
    onboardingStage: business.onboardingStage,
    checks,
    calendar: calendar ? { status: calendar.status, account: calendar.account, selected: Boolean(calendar.selectedCalendarId), lastSyncedAt: calendar.lastSyncedAt, error: calendar.error ? "Calendar synchronization failed." : null } : null,
    canActivate: Object.values(checks).every(Boolean),
    draft: parsedDraft.success ? parsedDraft.data : null,
    ownerUserId: owner?.userId ?? null,
    connectionId: calendar?.id ?? null,
  };
}

export async function setManagedLmcVoiceEnabled(context: Context, input: { actorUserId: string; tenantId: string; enabled: boolean; requestId: string }) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [setting] = await tx.select({ voiceEnabled: businesses.lmcVoiceEnabled }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1).for("update");
    if (!setting) throw Object.assign(new Error("CLIENT_SETTINGS_NOT_FOUND"), { status: 404, code: "not_found" });
    if (setting.voiceEnabled !== input.enabled) {
      await tx.update(businesses).set({ lmcVoiceEnabled: input.enabled, updatedAt: context.now?.() ?? new Date() }).where(eq(businesses.id, input.tenantId));
      await audit(tx, { actorUserId: input.actorUserId, action: "client.voice_enabled", tenantId: input.tenantId, changes: { enabled: input.enabled }, requestId: input.requestId });
    }
    return { tenantId: input.tenantId, voiceEnabled: input.enabled };
  });
}

export async function readManagedClientReadiness(context: Context, input: { actorUserId: string; tenantId: string; environment: ActivationEnvironment }): Promise<ManagedClientReadiness> {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const { draft: _draft, ownerUserId: _owner, connectionId: _connection, ...result } = await readinessInTransaction(tx, input);
    return result;
  });
}

export async function activateManagedLmcClient(context: Context, input: { actorUserId: string; tenantId: string; idempotencyKey: string; requestId: string; environment: ActivationEnvironment }) {
  const hash = requestHash({ tenantId: input.tenantId, senderEmail: input.environment.senderEmail });
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const previous = await previousOperation(tx, { actorUserId: input.actorUserId, action: `client.activate:${input.tenantId}`, idempotencyKey: input.idempotencyKey, hash });
    if (previous) return { ...(previous as { tenantId: string; activated: boolean }), repeated: true };
    const readiness = await readinessInTransaction(tx, { ...input, lock: true });
    if (!readiness.canActivate || !readiness.draft || !readiness.ownerUserId || !readiness.connectionId) {
      const missing = Object.entries(readiness.checks).filter(([, ready]) => !ready).map(([key]) => key);
      throw Object.assign(new Error("This client isn’t ready yet. Reload the page to see what’s missing."), { status: 409, code: "client_not_ready", missing });
    }
    const now = context.now?.() ?? new Date();
    const defaultStaff = await defaultStaffInTransaction(tx, input.tenantId);
    const [current] = await tx.select({ config: lmcSettings.config }).from(lmcSettings).where(eq(lmcSettings.tenantId, input.tenantId)).limit(1).for("update");
    const capture = current ? null : createReplyToken(input.tenantId);
    let serviceCount: number;
    if (current) {
      // Coming back from a pause keeps what was live, including the owner's own changes.
      const config = lmcBusinessSettingsSchema.parse({ ...current.config, fromEmail: input.environment.senderEmail });
      serviceCount = config.services.length;
      await tx.update(lmcSettings).set({ config, enabled: true, updatedAt: now }).where(eq(lmcSettings.tenantId, input.tenantId));
    } else {
      const configuredServices = await saveServicesInTransaction(tx, { tenantId: input.tenantId, staffId: defaultStaff.id, services: readiness.draft.settings.services, now });
      serviceCount = configuredServices.length;
      await replaceHoursInTransaction(tx, { tenantId: input.tenantId, hours: readiness.draft.hours, now });
      const config = lmcBusinessSettingsSchema.parse({ ...readiness.draft.settings, services: configuredServices, fromEmail: input.environment.senderEmail });
      await tx.insert(lmcSettings).values({ tenantId: input.tenantId, config, enabled: true, captureTokenHash: capture!.hash, createdAt: now, updatedAt: now });
    }
    await tx.update(calendarConnections).set({ staffId: defaultStaff.id, updatedAt: now }).where(and(eq(calendarConnections.id, readiness.connectionId), eq(calendarConnections.businessId, input.tenantId)));
    await tx.update(businesses).set({ status: "active", onboardingStage: "managed_active", updatedAt: now }).where(eq(businesses.id, input.tenantId));
    await enqueueOutbox(tx, { topic: "snapshot.refresh", businessId: input.tenantId, aggregateType: "business", aggregateId: input.tenantId, dedupeKey: `business:${input.tenantId}:snapshot:activation:${now.getTime()}`, payload: { businessId: input.tenantId, reason: "managed_client_activated" } });
    await audit(tx, { actorUserId: input.actorUserId, action: "client.activate", tenantId: input.tenantId, changes: { lifecycle: "active", ownerUserId: readiness.ownerUserId, serviceCount }, requestId: input.requestId });
    const response = { tenantId: input.tenantId, activated: true };
    // The operation record deliberately excludes the bearer capture token. The
    // database retains only its hash; a repeated request confirms activation
    // without recovering or replaying the capability.
    await recordOperation(tx, { actorUserId: input.actorUserId, action: `client.activate:${input.tenantId}`, idempotencyKey: input.idempotencyKey, hash, response });
    return { ...response, ...(capture ? { captureToken: capture.value } : {}), repeated: false };
  });
}

export async function pauseManagedLmcClient(context: Context, input: { actorUserId: string; tenantId: string; idempotencyKey: string; requestId: string }) {
  const hash = requestHash({ tenantId: input.tenantId });
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const action = `client.pause:${input.tenantId}`;
    const previous = await previousOperation(tx, { actorUserId: input.actorUserId, action, idempotencyKey: input.idempotencyKey, hash });
    if (previous) return { ...(previous as { tenantId: string; paused: boolean; changed: boolean }), repeated: true };
    const now = context.now?.() ?? new Date();
    const [business] = await tx.select({ status: businesses.status }).from(businesses).where(eq(businesses.id, input.tenantId)).limit(1).for("update");
    if (!business) throw Object.assign(new Error("CLIENT_NOT_FOUND"), { status: 404, code: "not_found" });
    const changed = business.status !== "paused";
    if (changed) await tx.update(businesses).set({ status: "paused", updatedAt: now }).where(eq(businesses.id, input.tenantId));
    await tx.update(lmcSettings).set({ enabled: false, updatedAt: now }).where(eq(lmcSettings.tenantId, input.tenantId));
    if (changed) await audit(tx, { actorUserId: input.actorUserId, action: "client.pause", tenantId: input.tenantId, changes: { lifecycle: "paused" }, requestId: input.requestId });
    const response = { tenantId: input.tenantId, paused: true, changed };
    await recordOperation(tx, { actorUserId: input.actorUserId, action, idempotencyKey: input.idempotencyKey, hash, response });
    return { ...response, repeated: false };
  });
}

/** Everything the client page shows, read in one transaction. */
export async function readManagedClientWorkspace(context: Context, input: { actorUserId: string; tenantId: string; environment: ActivationEnvironment }) {
  return await withBusinessTransaction(context.db, { actorType: "system", userId: input.actorUserId, businessId: input.tenantId }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const record = await readManagedLmcDraftInTransaction(tx, input);
    const { draft: _draft, ownerUserId: _owner, connectionId: _connection, ...readiness } = await readinessInTransaction(tx, input);
    const now = context.now?.() ?? new Date();
    const history = await tx.select({ id: platformAdminAuditEvents.id, action: platformAdminAuditEvents.action, changes: platformAdminAuditEvents.changes, createdAt: platformAdminAuditEvents.createdAt }).from(platformAdminAuditEvents)
      .where(and(eq(platformAdminAuditEvents.targetType, "business"), eq(platformAdminAuditEvents.targetId, input.tenantId))).orderBy(desc(platformAdminAuditEvents.createdAt)).limit(30);
    const recentCalls = await tx.select({ id: calls.id, status: calls.status, disposition: calls.disposition, startedAt: calls.startedAt, endedAt: calls.endedAt, durationSeconds: calls.providerDurationSeconds }).from(calls)
      .where(eq(calls.businessId, input.tenantId)).orderBy(desc(calls.startedAt)).limit(20);
    const incidents = await tx.select({ id: operationalIncidents.id, category: operationalIncidents.category, severity: operationalIncidents.severity, description: operationalIncidents.description, status: operationalIncidents.status, occurrenceCount: operationalIncidents.occurrenceCount, lastSeenAt: operationalIncidents.lastSeenAt }).from(operationalIncidents)
      .where(and(eq(operationalIncidents.businessId, input.tenantId), inArray(operationalIncidents.status, ["open", "acknowledged"]))).orderBy(desc(operationalIncidents.lastSeenAt)).limit(20);
    return {
      record, readiness, history, recentCalls, incidents,
      checklist: await readManagedOnboardingChecklistInTransaction(tx, input),
      limits: await readManagedOperationalLimitsInTransaction(tx, input),
      usage: await getUsageStatusInTransaction(tx, { businessId: input.tenantId, periodKey: periodKeyFor(now) }),
      capabilities: await readManagedTenantCapabilitiesInTransaction(tx, input),
      diagnostics: await readManagedOperationalDiagnosticsInTransaction(tx, input),
    };
  });
}

export type ManagedClientWorkspace = Awaited<ReturnType<typeof readManagedClientWorkspace>>;
