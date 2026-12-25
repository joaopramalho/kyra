import { randomUUID } from "node:crypto";
import {
  accounts, agentEvaluationCalls, agentEvaluationRuns, billingUsageEvents, businesses, businessInvitations, businessMemberships, calendarConnections, calls, createDatabaseClient, operationalIncidents,
  phoneNumbers, platformAdminAuditEvents, platformAdminOperations, staff, tenantOperationalLimits, unitEconomicsEvents, users,
} from "@lobbystack/db";
import { activateManagedLmcClient, inviteManagedLmcOwner, pauseManagedLmcClient, provisionManagedLmcClient, setManagedLmcVoiceEnabled, updateManagedOperationalLimits } from "@lobbystack/domain";
import { eq, inArray } from "drizzle-orm";

import { hashReplacementPassword } from "../../src/lib/password";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How far a made-up client got. Each stage includes everything before it. */
const stages = ["created", "expired", "invited", "accepted", "calendar", "phone", "limits", "ready", "live"] as const;
type Stage = (typeof stages)[number];
type Client = { name: string; trade: string; zone?: string; stage: Stage; used?: number; limit?: number; calls?: number; problem?: string; paused?: boolean; block?: boolean; calendarDown?: boolean; missingCost?: boolean; quietDays?: number };

export const operatorClients: Client[] = [
  { name: "Bayside Roofing", trade: "Roofing", stage: "live", used: 212, limit: 500, calls: 61 },
  { name: "Northside Plumbing", trade: "Plumbing", zone: "America/Chicago", stage: "live", used: 431, limit: 500, calls: 140 },
  { name: "Cedar Valley HVAC", trade: "HVAC", stage: "live", used: 300, limit: 300, calls: 96, block: true, problem: "call_limit_increase_requested" },
  { name: "Summit Garage Doors", trade: "Garage doors", zone: "America/Denver", stage: "live", used: 38, limit: 300, calls: 14, calendarDown: true },
  { name: "Harbor Electric", trade: "Electrical", stage: "live", used: 95, limit: 400, calls: 33, missingCost: true },
  { name: "Lakeview Landscaping", trade: "Landscaping", stage: "live", used: 12, limit: 200, calls: 5, quietDays: 19 },
  { name: "Redwood Pest Control", trade: "Pest control", zone: "America/Los_Angeles", stage: "live", used: 167, limit: 400, calls: 58 },
  { name: "Blue Ridge Painting", trade: "Painting", stage: "live", used: 74, limit: 300, calls: 21 },
  { name: "Desert Sun Solar", trade: "Solar", zone: "America/Phoenix", stage: "live", used: 0, limit: 300, calls: 0 },
  { name: "Fitzgerald-Montgomery & Sons Foundation Repair", trade: "Foundation repair", stage: "live", used: 143, limit: 400, calls: 40, problem: "repeated_call_failures" },
  { name: "Clearwater Pools", trade: "Pools", stage: "live", used: 51, limit: 200, calls: 17, paused: true },
  { name: "Pine Street Appliance", trade: "Appliance repair", stage: "live", used: 8, limit: 200, calls: 4, paused: true },
  { name: "Metro Drain Pros", trade: "Drains", stage: "ready" },
  { name: "Golden Gate Windows", trade: "Windows", zone: "America/Los_Angeles", stage: "limits" },
  { name: "Lone Star Fencing", trade: "Fencing", zone: "America/Chicago", stage: "phone" },
  { name: "Evergreen Tree Service", trade: "Tree service", stage: "calendar" },
  { name: "Coastal Gutters", trade: "Gutters", stage: "accepted" },
  { name: "Ironwood Remodeling", trade: "Remodeling", stage: "invited" },
  { name: "Prairie Septic", trade: "Septic", zone: "America/Chicago", stage: "expired" },
  { name: "Magnolia Cleaning Co", trade: "Cleaning", stage: "created" },
];

export type OperatorConsole = { email: string; password: string; ids: Map<string, string>; /** Call after signing in, to open the console. */ passSecondFactor: () => Promise<void>; close: () => Promise<void> };

/** An operator with twenty made-up clients, built through the same functions the console calls. */
export async function createOperatorConsole(databaseUrl: string): Promise<OperatorConsole> {
  const database = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: databaseUrl });
  const { db } = database;
  const run = randomUUID().slice(0, 8);
  const actor = randomUUID(), email = `operator-${run}@example.invalid`, password = `Operator-${randomUUID()}!`;
  const passwordHash = await hashReplacementPassword(password);
  const environment = { senderEmail: "team@example.test", emailProviderReady: true };
  const ids = new Map<string, string>(), owners: string[] = [];
  const now = Date.now(), monthKey = new Date(now).toISOString().slice(0, 7), monthStart = Date.parse(`${monthKey}-01T00:00:00Z`);
  // Early in a month there isn't much of it to spread calls over.
  const within = (daysAgo: number) => new Date(Math.max(monthStart, now - daysAgo * DAY));

  await db.insert(users).values({ id: actor, name: "Console operator", email, normalizedEmail: email, emailVerified: true, passwordHash, platformRole: "platform_admin", twoFactorEnabled: true });
  await db.insert(accounts).values({ userId: actor, providerId: "credential", accountId: actor, password: passwordHash });

  for (const [index, client] of operatorClients.entries()) {
    const slug = `${client.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${run}`;
    const ownerEmail = `owner-${index}-${run}@example.invalid`;
    const reached = (stage: Stage) => stages.indexOf(client.stage) >= stages.indexOf(stage);
    const action = () => ({ actorUserId: actor, idempotencyKey: randomUUID(), requestId: randomUUID() });
    const { tenantId } = await provisionManagedLmcClient({ db }, { ...action(), draft: {
      name: client.name, slug, timezone: client.zone ?? "America/New_York", businessType: client.trade, ownerEmail,
      hours: [1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek, openMinutes: 480, closeMinutes: 1020 })),
      settings: {
        ownerEmail, fromEmail: environment.senderEmail, physicalAddress: `${100 + index} Main Street, Springfield`, serviceAreaZips: ["33101", "33102"], serviceAreaCities: ["Springfield"],
        services: [{ slug: "estimate", name: `${client.trade} estimate`, aliases: ["quote"], durationMinutes: 60 }, { slug: "repair", name: `${client.trade} repair`, aliases: [], durationMinutes: 90 }],
        emergencyKeywords: ["gas smell"], emergencyText: "Leave the property and contact emergency services immediately.", priceInformation: "Estimates are free.", tone: "professional",
        confidenceThreshold: 0.8, tools: ["availability", "book", "handoff"], followups: { enabled: false, maxTouches: 0, delaysHours: [], dailyCap: 0 },
      },
    } });
    ids.set(client.name, tenantId);
    await db.update(businesses).set({ createdAt: new Date(now - (index + 2) * DAY) }).where(eq(businesses.id, tenantId));
    if (!reached("expired")) continue;

    const { invitationId } = await inviteManagedLmcOwner({ db }, { ...action(), tenantId, appBaseUrl: "http://localhost:13000" });
    const sentAt = new Date(now - (client.stage === "expired" ? 9 : 3) * DAY);
    await db.update(businessInvitations).set({ createdAt: sentAt, expiresAt: new Date(sentAt.getTime() + 7 * DAY), ...(reached("accepted") ? { status: "accepted" } : {}) }).where(eq(businessInvitations.id, invitationId));
    if (!reached("accepted")) continue;

    const ownerId = randomUUID();
    owners.push(ownerId);
    await db.insert(users).values({ id: ownerId, name: "Client owner", email: ownerEmail, normalizedEmail: ownerEmail, emailVerified: true });
    await db.insert(businessMemberships).values({ businessId: tenantId, userId: ownerId, role: "business_owner", status: "active" });
    if (!reached("calendar")) continue;

    const [member] = await db.select({ id: staff.id }).from(staff).where(eq(staff.businessId, tenantId)).limit(1);
    const [calendar] = await db.insert(calendarConnections).values({ businessId: tenantId, ownerUserId: ownerId, staffId: member!.id, provider: "google", externalAccountId: ownerEmail, selectedCalendarId: "primary", encryptedAccessToken: "fixture", status: "connected", lastSyncedAt: new Date(now - HOUR) }).returning({ id: calendarConnections.id });
    if (reached("phone")) await db.insert(phoneNumbers).values({ businessId: tenantId, e164: `+13055550${100 + index}`, providerPhoneId: `PN${randomUUID().replaceAll("-", "").toUpperCase()}`, voiceEnabled: true, smsEnabled: false, status: "active" });
    if (reached("limits")) await updateManagedOperationalLimits({ db }, { actorUserId: actor, tenantId, requestId: randomUUID(), settings: { voiceMinutesLimit: client.limit ?? 300, voiceCallCountLimit: null, maxConcurrentCalls: 3, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: true, warningThresholdPercent: 80, limitBehavior: client.block ? "block_new_calls" : "warn_only" } });
    if (reached("ready")) await setManagedLmcVoiceEnabled({ db }, { actorUserId: actor, tenantId, enabled: true, requestId: randomUUID() });
    if (!reached("live")) continue;

    await activateManagedLmcClient({ db }, { ...action(), tenantId, environment });
    const count = client.calls ?? 0;
    const history = Array.from({ length: count }, (_, call) => {
      const startedAt = within((client.quietDays ?? 0) + (call * 20) / count + 0.1), seconds = 60 + (call * 37) % 240;
      const outcome = client.problem === "repeated_call_failures" && call < 3 ? "failed" : (["booked", "message_taking", "completed", "completed"] as const)[call % 4]!;
      return { businessId: tenantId, provider: "openai", providerCallId: randomUUID(), transport: "telephone" as const, status: outcome === "failed" ? "failed" : "completed", disposition: outcome, startedAt, endedAt: new Date(startedAt.getTime() + seconds * 1000), providerDurationSeconds: seconds };
    });
    if (history.length) await db.insert(calls).values(history);
    if (count) {
      await db.insert(billingUsageEvents).values([
        { businessId: tenantId, periodKey: monthKey, sourceKey: randomUUID(), usageKind: "voice_seconds", quantity: (client.used ?? 0) * 60, isFinal: true },
        { businessId: tenantId, periodKey: monthKey, sourceKey: randomUUID(), usageKind: "voice_calls", quantity: count, isFinal: true },
      ]);
      await db.insert(unitEconomicsEvents).values([
        { businessId: tenantId, monthKey, occurredAt: within(1), eventKey: randomUUID(), eventKind: "voice_ai", channel: "voice", provider: "openai", costUsd: (client.used ?? 0) * 0.06, costBasis: "estimated" },
        { businessId: tenantId, monthKey, occurredAt: within(1), eventKey: randomUUID(), eventKind: "voice_provider", channel: "voice", provider: "twilio", ...(client.missingCost ? {} : { costUsd: (client.used ?? 0) * 0.0085, costBasis: "actual" }) },
      ]);
    }
    if (client.problem) await db.insert(operationalIncidents).values({ businessId: tenantId, service: "tenant_operations", severity: "error", category: client.problem, description: "Recorded by the console fixture.", fingerprint: randomUUID(), occurrenceCount: 3, firstSeenAt: new Date(now - DAY), lastSeenAt: new Date(now - HOUR) });
    if (client.calendarDown) await db.update(calendarConnections).set({ lastSyncedAt: new Date(now - 3 * DAY) }).where(eq(calendarConnections.id, calendar!.id));
    if (client.paused) await pauseManagedLmcClient({ db }, { ...action(), tenantId });
  }

  const tested = ids.get("Bayside Roofing")!;
  const [run1] = await db.insert(agentEvaluationRuns).values({ businessId: tested, status: "completed", toNumber: "+13055550100", createdByUserId: actor, createdAt: within(1), finishedAt: within(1) }).returning();
  const graded = { runId: run1!.id, businessId: tested, status: "completed", startedAt: within(1), finishedAt: within(1), durationSeconds: 94, providerCredits: 640 };
  await db.insert(agentEvaluationCalls).values([
    { ...graded, position: 0, scenarioId: "booking_full_address", verdict: "passed", reason: "Booked the first weekday time once and read the address back correctly.", checks: [{ id: "answered", passed: true }, { id: "booked", passed: true }, { id: "address_saved", passed: true }], transcript: [{ speaker: "receptionist", text: "Thanks for calling Bayside Roofing. How can I help?", at: 1 }, { speaker: "caller", text: "Hi, uh, I need someone to come look at a leak.", at: 5 }] },
    { ...graded, position: 1, scenarioId: "goodbye", verdict: "failed", reason: "It answered the question but stayed on the line after the goodbye.", checks: [{ id: "answered", passed: true }, { id: "not_booked", passed: true }, { id: "receptionist_hung_up", passed: false }], transcript: [{ speaker: "caller", text: "Okay, perfect, thanks a lot, bye bye", at: 30 }] },
    { runId: run1!.id, businessId: tested, position: 2, scenarioId: "silence", status: "error", errorCode: "call_refused" },
  ]);

  // Signing in would now ask for a code, which a test has no authenticator app for.
  await db.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, actor));
  return {
    email, password, ids,
    async passSecondFactor() { await db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, actor)); },
    async close() {
      const created = (await db.select({ id: platformAdminAuditEvents.targetId }).from(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, actor))).map((row) => row.id);
      const businessIds = (await db.select({ id: businesses.id }).from(businesses).where(inArray(businesses.id, [...new Set([...ids.values(), ...created.filter((id): id is string => /^[0-9a-f-]{36}$/.test(id ?? ""))])]))).map((row) => row.id);
      await db.delete(platformAdminOperations).where(eq(platformAdminOperations.actorUserId, actor));
      await db.delete(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, actor));
      await db.delete(operationalIncidents).where(inArray(operationalIncidents.businessId, businessIds));
      await db.delete(tenantOperationalLimits).where(inArray(tenantOperationalLimits.businessId, businessIds));
      await db.delete(businesses).where(inArray(businesses.id, businessIds));
      await db.delete(users).where(inArray(users.id, [actor, ...owners]));
      await database.pool.end();
    },
  };
}
