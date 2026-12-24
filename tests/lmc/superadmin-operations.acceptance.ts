import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, like, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  acceptInvitation, activateManagedLmcClient, inviteManagedLmcOwner, listManagedClientBoard, pauseManagedLmcClient, provisionManagedLmcClient,
  readManagedClientWorkspace, readManagedLmcDraft, setManagedLmcVoiceEnabled, updateManagedLmcDraft, updateManagedOperationalLimits,
} from "@lobbystack/domain";
import {
  businessHours, businessInvitations, businesses, calendarConnections, calls, lmcJobs, lmcLeads, lmcSettings, operationalIncidents, outboxMessages, phoneNumbers,
  platformAdminAuditEvents, platformAdminOperations, receptionistProfiles, services, staff, tenantCapabilityOverrides, tenantOperationalLimits, unitEconomicsEvents, billingUsageEvents, users,
  type Database,
} from "@lobbystack/db";
import { createLmcHarness } from "./support/harness";
import { openLmcTestDatabase } from "./support/database";

const environment = { senderEmail: "team@example.invalid", emailProviderReady: true };

function draft(name: string, ownerEmail: string) {
  return {
    name, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 8)}`, timezone: "America/New_York", businessType: "HVAC", ownerEmail,
    hours: [{ dayOfWeek: 1, openMinutes: 480, closeMinutes: 1020 }],
    settings: {
      ownerEmail, fromEmail: environment.senderEmail, physicalAddress: "100 Main Street, Miami FL 33101", serviceAreaZips: ["33101"], serviceAreaCities: ["Miami"],
      services: [{ slug: "hvac-repair", name: "HVAC repair", aliases: ["AC repair"], durationMinutes: 60 }, { slug: "tune-up", name: "Tune-up", aliases: [], durationMinutes: 45 }],
      emergencyKeywords: ["gas smell"], emergencyText: "Leave the property and contact emergency services immediately.", priceInformation: "", tone: "professional" as const,
      confidenceThreshold: 0.8, tools: ["availability" as const, "book" as const, "handoff" as const], followups: { enabled: false, maxTouches: 0, delaysHours: [], dailyCap: 0 },
    },
  };
}

type Scenario = {
  context: { db: Database }; actor: string; ownerId: string; ownerEmail: string;
  db: ReturnType<typeof openLmcTestDatabase>;
  create: (request: ReturnType<typeof draft>) => Promise<string>;
  /** Accepts the newest invitation link, like the owner clicking it in their email. */
  accept: (tenantId: string) => Promise<void>;
  connectCalendar: (tenantId: string) => Promise<void>;
};

async function scenario(run: (input: Scenario) => Promise<void>) {
  const adminFixture = await createLmcHarness({ now: "2030-01-09T03:40:00Z" });
  const ownerFixture = await createLmcHarness({ now: "2030-01-09T03:40:00Z" });
  const db = openLmcTestDatabase();
  const actor = adminFixture.ownerId, ownerId = ownerFixture.ownerId, ownerEmail = `${ownerId}@example.invalid`;
  const context = { db: db.app.db }, created: string[] = [];
  try {
    await db.admin.db.update(users).set({ platformRole: "platform_admin", emailVerified: true, twoFactorEnabled: true }).where(eq(users.id, actor));
    await db.admin.db.update(users).set({ emailVerified: true }).where(eq(users.id, ownerId));
    await run({
      context, actor, ownerId, ownerEmail, db,
      async create(request) {
        const client = await provisionManagedLmcClient(context, { actorUserId: actor, idempotencyKey: randomUUID(), requestId: randomUUID(), draft: request });
        created.push(client.tenantId);
        return client.tenantId;
      },
      async accept(tenantId) {
        const [message] = await db.admin.db.select({ payload: outboxMessages.payload }).from(outboxMessages).where(and(eq(outboxMessages.businessId, tenantId), eq(outboxMessages.topic, "email.send"))).orderBy(desc(outboxMessages.createdAt)).limit(1);
        const tokenHash = createHash("sha256").update(String((message!.payload as { token: string }).token)).digest("hex");
        await acceptInvitation(context, { userId: ownerId, tokenHash, verifiedEmail: ownerEmail });
      },
      async connectCalendar(tenantId) {
        const [member] = await db.admin.db.select({ id: staff.id }).from(staff).where(eq(staff.businessId, tenantId)).limit(1);
        await db.admin.db.insert(calendarConnections).values({ businessId: tenantId, ownerUserId: ownerId, staffId: member!.id, provider: "google", externalAccountId: ownerEmail, selectedCalendarId: "primary", encryptedAccessToken: "encrypted-test-token", status: "connected", lastSyncedAt: new Date() });
      },
    });
  } finally {
    await db.admin.db.delete(platformAdminOperations).where(eq(platformAdminOperations.actorUserId, actor));
    await db.admin.db.delete(platformAdminAuditEvents).where(eq(platformAdminAuditEvents.actorUserId, actor));
    for (const id of created) {
      await db.admin.db.delete(operationalIncidents).where(eq(operationalIncidents.businessId, id));
      await db.admin.db.delete(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, id));
      await db.admin.db.delete(tenantCapabilityOverrides).where(eq(tenantCapabilityOverrides.businessId, id));
      await db.admin.db.delete(businesses).where(eq(businesses.id, id));
    }
    await ownerFixture.close(); await adminFixture.close(); await db.close();
  }
}

it("walks one client through every step and says who has to act", async () => {
  await scenario(async ({ context, actor, ownerId, ownerEmail, db, create, accept, connectCalendar }) => {
    const tenantId = await create(draft("Board Plumbing", ownerEmail));
    const row = async () => (await listManagedClientBoard(context, { actorUserId: actor })).find((client) => client.id === tenantId)!;
    const step = async () => { const { step, waitingOn } = await row(); return `${step}:${waitingOn}`; };
    expect(await step()).toBe("invite_owner:operator");

    const invite = (resend = false) => inviteManagedLmcOwner(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), appBaseUrl: "http://localhost:3000", ...(resend ? { resend } : {}) });
    const first = await invite();
    expect(await step()).toBe("owner_accepts:client");
    expect(await invite()).toMatchObject({ created: false, invitationId: first.invitationId });
    const second = await invite(true);
    expect(second.invitationId).not.toBe(first.invitationId);
    const pending = await db.admin.db.select({ id: businessInvitations.id }).from(businessInvitations).where(and(eq(businessInvitations.businessId, tenantId), eq(businessInvitations.status, "pending")));
    expect(pending).toEqual([{ id: second.invitationId }]);
    await db.admin.db.update(businessInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(businessInvitations.id, second.invitationId));
    expect(await step()).toBe("resend_invitation:operator");
    await invite();
    await accept(tenantId);
    expect(await step()).toBe("owner_connects_calendar:client");
    await connectCalendar(tenantId);
    expect(await step()).toBe("assign_phone:operator");

    const e164 = `+1555${String(Date.now()).slice(-7)}`;
    await db.admin.db.insert(phoneNumbers).values({ businessId: tenantId, e164, providerPhoneId: `PN${randomUUID().replaceAll("-", "").toUpperCase()}`, voiceEnabled: true, smsEnabled: false, status: "active" });
    // A new client already has the default limits, so there is nothing to set.
    expect(await row()).toMatchObject({ limitsConfigured: true, minutesLimit: 500, callsLimit: null, warningPercent: 80, limitBehavior: "warn_only" });
    expect(await step()).toBe("turn_on_calls:operator");
    await db.admin.db.delete(tenantOperationalLimits).where(eq(tenantOperationalLimits.businessId, tenantId));
    expect(await step()).toBe("set_limits:operator");
    await updateManagedOperationalLimits(context, { actorUserId: actor, tenantId, requestId: randomUUID(), settings: { voiceMinutesLimit: 10, voiceCallCountLimit: null, maxConcurrentCalls: 2, unlimitedVoiceMinutes: false, unlimitedVoiceCalls: false, warningThresholdPercent: 80, limitBehavior: "block_new_calls" } });
    expect(await step()).toBe("turn_on_calls:operator");
    await setManagedLmcVoiceEnabled(context, { actorUserId: actor, tenantId, enabled: true, requestId: randomUUID() });
    expect(await step()).toBe("activate:operator");
    await activateManagedLmcClient(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), environment });
    expect(await step()).toBe("none:nobody");

    const now = new Date(), monthKey = now.toISOString().slice(0, 7);
    await db.admin.db.insert(calls).values({ businessId: tenantId, provider: "openai", providerCallId: randomUUID(), transport: "telephone", status: "completed", startedAt: now });
    await db.admin.db.insert(billingUsageEvents).values([
      { businessId: tenantId, periodKey: monthKey, sourceKey: randomUUID(), usageKind: "voice_seconds", quantity: 300, isFinal: true },
      // A call in progress holds its longest possible length; that isn't use yet.
      { businessId: tenantId, periodKey: monthKey, sourceKey: randomUUID(), usageKind: "voice_seconds", quantity: 1800, isFinal: false },
    ]);
    await db.admin.db.insert(unitEconomicsEvents).values({ businessId: tenantId, monthKey, occurredAt: now, eventKey: randomUUID(), eventKind: "voice_ai", channel: "voice", provider: "openai", costUsd: 0.42, costBasis: "estimated" });
    expect(await row()).toMatchObject({ phone: e164, minutesUsed: 5, minutesLimit: 10, callsUsed: 1, costUsd: 0.42, costMissing: 0, step: "none" });
    await db.admin.db.insert(billingUsageEvents).values({ businessId: tenantId, periodKey: monthKey, sourceKey: randomUUID(), usageKind: "voice_seconds", quantity: 300, isFinal: true });
    expect(await step()).toBe("limit_reached:operator");
    await db.admin.db.insert(operationalIncidents).values({ businessId: tenantId, service: "tenant_operations", severity: "error", category: "calendar_disconnected", description: "fixture", fingerprint: randomUUID(), firstSeenAt: now, lastSeenAt: now });
    expect(await step()).toBe("resolve_problem:operator");
    await db.admin.db.delete(operationalIncidents).where(eq(operationalIncidents.businessId, tenantId));

    // Pausing twice in a row, with an activation in between, must pause both times.
    for (let round = 0; round < 2; round += 1) {
      await pauseManagedLmcClient(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID() });
      expect(await step()).toBe("resume:nobody");
      await activateManagedLmcClient(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), environment });
    }
    const [lead] = await db.admin.db.insert(lmcLeads).values({ tenantId, email: "caller@example.invalid", replyTokenHash: createHash("sha256").update(tenantId).digest("hex") }).returning({ id: lmcLeads.id });
    const [job] = await db.admin.db.insert(lmcJobs).values({ tenantId, leadId: lead!.id, kind: "send", dedupeKey: randomUUID(), payload: {}, status: "failed", updatedAt: new Date() }).returning({ id: lmcJobs.id });
    expect((await row()).lifecycle).toBe("error");
    // An old failure is history, not a client in trouble.
    await db.admin.db.update(lmcJobs).set({ updatedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(lmcJobs.id, job!.id));
    expect((await row()).lifecycle).toBe("active");

    const found = async (term: string) => (await db.app.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', ${actor}, true), set_config('app.actor_type', 'operator', true)`);
      return await tx.execute<{ id: string }>(sql`select id from app.superadmin_clients(${term}, 25, 0)`);
    })).rows.map((client) => client.id);
    expect(await found(e164.slice(-7))).toEqual([tenantId]);
    expect(await found("BOARD PLUMB")).toContain(tenantId);
    expect(await found("%")).toEqual([]);
    await expect(listManagedClientBoard(context, { actorUserId: ownerId })).rejects.toThrow();
  });
}, 60_000);

it("applies edits to a live client, keeps the owner's own changes through a pause, and drops removed services", async () => {
  await scenario(async ({ context, actor, ownerEmail, db, create, accept, connectCalendar }) => {
    const request = draft("Live Edits", ownerEmail), tenantId = await create(request);
    const [profile] = await db.admin.db.select({ summary: receptionistProfiles.summary }).from(receptionistProfiles).where(eq(receptionistProfiles.businessId, tenantId));
    expect(profile!.summary).toBe("Live Edits handles HVAC service requests.");
    expect(await readManagedLmcDraft(context, { actorUserId: actor, tenantId })).toMatchObject({ live: false, editable: true, revision: 1 });
    await expect(create({ ...draft("Copycat", ownerEmail), slug: request.slug })).rejects.toMatchObject({ status: 409, code: "slug_taken" });

    await inviteManagedLmcOwner(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), appBaseUrl: "http://localhost:3000" });
    await accept(tenantId);
    await connectCalendar(tenantId);
    await activateManagedLmcClient(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), environment });

    // The owner changes prices and closes later from their own dashboard.
    const [settings] = await db.admin.db.select({ config: lmcSettings.config }).from(lmcSettings).where(eq(lmcSettings.tenantId, tenantId));
    await db.admin.db.update(lmcSettings).set({ config: { ...(settings!.config as object), priceInformation: "Visits cost $89.", ownerEmail: "office@example.invalid" } as never }).where(eq(lmcSettings.tenantId, tenantId));
    await db.admin.db.update(businessHours).set({ closeMinutes: 1200 }).where(eq(businessHours.businessId, tenantId));
    await pauseManagedLmcClient(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID() });
    await activateManagedLmcClient(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), environment });

    const live = await readManagedLmcDraft(context, { actorUserId: actor, tenantId });
    expect(live).toMatchObject({ live: true, editable: true, draft: { hours: [{ dayOfWeek: 1, openMinutes: 480, closeMinutes: 1200 }], settings: { priceInformation: "Visits cost $89." } } });

    const edited = { ...live.draft, name: "Live Edits & Sons", settings: { ...live.draft.settings, emergencyKeywords: ["gas smell", "sparks"], services: [{ ...live.draft.settings.services[0]!, durationMinutes: 90 }, { slug: "duct-cleaning", name: "Duct cleaning", aliases: [], durationMinutes: 120 }] } };
    // The owner saves something while the console still shows the older version.
    const save = (config: object) => db.admin.db.update(lmcSettings).set({ config: config as never }).where(eq(lmcSettings.tenantId, tenantId));
    const [before] = await db.admin.db.select({ config: lmcSettings.config }).from(lmcSettings).where(eq(lmcSettings.tenantId, tenantId));
    await save({ ...(before!.config as object), priceInformation: "Visits cost $99." });
    await expect(updateManagedLmcDraft(context, { actorUserId: actor, tenantId, expectedRevision: live.revision, expectedVersion: live.version, requestId: randomUUID(), draft: edited })).rejects.toMatchObject({ code: "revision_conflict" });
    await save(before!.config as object);
    expect(await updateManagedLmcDraft(context, { actorUserId: actor, tenantId, expectedRevision: live.revision, expectedVersion: live.version, requestId: randomUUID(), draft: edited })).toMatchObject({ revision: live.revision + 1, changed: true, live: true });
    await expect(updateManagedLmcDraft(context, { actorUserId: actor, tenantId, expectedRevision: live.revision, requestId: randomUUID(), draft: edited })).rejects.toMatchObject({ code: "revision_conflict" });

    const [saved] = await db.admin.db.select({ config: lmcSettings.config, enabled: lmcSettings.enabled }).from(lmcSettings).where(eq(lmcSettings.tenantId, tenantId));
    expect(saved).toMatchObject({ enabled: true, config: { priceInformation: "Visits cost $89.", ownerEmail: "office@example.invalid", emergencyKeywords: ["gas smell", "sparks"], services: [{ name: "HVAC repair" }, { name: "Duct cleaning" }] } });
    const catalog = await db.admin.db.select({ slug: services.slug, active: services.active, minutes: services.durationMinutes }).from(services).where(eq(services.businessId, tenantId));
    expect(catalog.toSorted((a, b) => a.slug.localeCompare(b.slug))).toEqual([{ slug: "duct-cleaning", active: true, minutes: 120 }, { slug: "hvac-repair", active: true, minutes: 90 }, { slug: "tune-up", active: false, minutes: 45 }]);
    const [renamed] = await db.admin.db.select({ greeting: receptionistProfiles.greeting, summary: receptionistProfiles.summary }).from(receptionistProfiles).where(eq(receptionistProfiles.businessId, tenantId));
    expect(renamed).toEqual({ greeting: "Thanks for calling Live Edits & Sons.", summary: "Live Edits & Sons handles HVAC service requests." });
    expect(await db.admin.db.select({ id: outboxMessages.id }).from(outboxMessages).where(and(eq(outboxMessages.businessId, tenantId), like(outboxMessages.dedupeKey, "%:snapshot:details:%")))).toHaveLength(1);

    const workspace = await readManagedClientWorkspace(context, { actorUserId: actor, tenantId, environment });
    expect(workspace.readiness.status).toBe("active");
    expect(workspace.history.map((event) => event.action)).toEqual(expect.arrayContaining(["client.create", "client.invite", "client.activate", "client.pause", "client.draft.update"]));
  });
}, 60_000);

it("cancels the invitation sent to an address that is no longer the owner's", async () => {
  await scenario(async ({ context, actor, ownerEmail, db, create }) => {
    const tenantId = await create(draft("Wrong Address", "typo@example.invalid"));
    await inviteManagedLmcOwner(context, { actorUserId: actor, tenantId, idempotencyKey: randomUUID(), requestId: randomUUID(), appBaseUrl: "http://localhost:3000" });
    const { draft: stored, revision } = await readManagedLmcDraft(context, { actorUserId: actor, tenantId });
    await updateManagedLmcDraft(context, { actorUserId: actor, tenantId, expectedRevision: revision, requestId: randomUUID(), draft: { ...stored, ownerEmail, settings: { ...stored.settings, ownerEmail } } });
    expect(await db.admin.db.select({ email: businessInvitations.email, status: businessInvitations.status }).from(businessInvitations).where(eq(businessInvitations.businessId, tenantId))).toEqual([{ email: "typo@example.invalid", status: "revoked" }]);
    const [row] = (await listManagedClientBoard(context, { actorUserId: actor })).filter((client) => client.id === tenantId);
    expect(row).toMatchObject({ step: "invite_owner", ownerEmail });
  });
}, 60_000);
