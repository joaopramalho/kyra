import { createHash, randomUUID } from "node:crypto";
import {
  accounts, agentRules, appointments, businesses, businessHours, businessMemberships, calls, contacts, conversations, conversationSessions,
  createDatabaseClient, inboxItems, knowledgeSnippets, leadOutcomes, lmcLeads, lmcMessages, lmcSettings, phoneNumbers, receptionistProfiles,
  services, staff, staffServiceAssignments, tenantCapabilityOverrides, transcripts, users,
} from "@lobbystack/db";
import { eq } from "drizzle-orm";

import { hashReplacementPassword } from "../../src/lib/password";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const tokenHash = () => createHash("sha256").update(randomUUID()).digest("hex");
const timezone = "America/New_York";

const people = [
  { name: "Maria Alvarez", phone: "+13055550142" }, { name: "Marcus Reed", phone: "+13055550117" },
  { name: "Danielle Brooks", phone: "+17865550128" }, { name: "Tom Whitaker", phone: "+19545550163" },
  { name: "Priya Nair", phone: "+13055550175" }, { name: "Owen Castillo", phone: "+17865550191" },
  { name: "Grace Holloway", phone: "+15615550104" }, { name: null, phone: "+13055550188" },
  { name: "Leonard Fitzgerald-Montgomery", phone: "+19545550139" }, { name: "Sofia Marin", phone: "+13055550156" },
  { name: "Hank Dorsey", phone: "+17865550110" }, { name: "Renee Joubert", phone: "+15615550121" },
] as const;

export type PilotWorkspace = { email: string; password: string; businessId: string; callId: string; contactId: string; close: () => Promise<void> };

/** A client workspace as the pilot runs it: real rows for synthetic people, no route mocks. */
export async function createPilotWorkspace(databaseUrl: string, options: { empty?: boolean; emailEnabled?: boolean } = {}): Promise<PilotWorkspace> {
  const database = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: databaseUrl });
  const businessId = randomUUID();
  const userId = randomUUID();
  const email = `pilot-${randomUUID()}@example.invalid`;
  const password = `Pilot-${randomUUID()}!`;
  const passwordHash = await hashReplacementPassword(password);
  const now = Date.now();
  let callId = "";
  let contactId = "";
  await database.db.insert(users).values({ id: userId, name: "Sam Porter", email, normalizedEmail: email, emailVerified: true, passwordHash });
  await database.db.insert(accounts).values({ userId, providerId: "credential", accountId: userId, password: passwordHash });
  await database.db.transaction(async (tx) => {
    await tx.insert(businesses).values({ id: businessId, slug: `pilot-${businessId}`, name: "Bayside Roofing", timezone, businessType: "service_company", onboardingStage: "complete", lmcVoiceEnabled: true, websiteUrl: "https://bayside.example.invalid" });
    await tx.insert(businessMemberships).values({ businessId, userId, role: "business_owner", status: "active" });
    await tx.update(users).set({ activeBusinessId: businessId }).where(eq(users.id, userId));
    await tx.insert(tenantCapabilityOverrides).values({ businessId, capabilities: { email_automation: options.emailEnabled ?? true }, updatedByUserId: userId });
    await tx.insert(businessHours).values([1, 2, 3, 4, 5].map((dayOfWeek) => ({ businessId, dayOfWeek, openMinutes: 8 * 60, closeMinutes: 17 * 60 })));
    const [inspector] = await tx.insert(staff).values({ businessId, name: "Jamie Rivers", timezone }).returning({ id: staff.id });
    const offered = await tx.insert(services).values([
      { businessId, name: "Roof inspection", slug: "roof-inspection", durationMinutes: 60, description: "A look at the roof, gutters and attic, with photos." },
      { businessId, name: "Leak repair", slug: "leak-repair", durationMinutes: 90, description: "Find and patch an active leak." },
      { businessId, name: "Replacement estimate", slug: "replacement-estimate", durationMinutes: 60 },
    ]).returning({ id: services.id, name: services.name });
    await tx.insert(staffServiceAssignments).values(offered.map((service) => ({ businessId, staffId: inspector!.id, serviceId: service.id })));
    await tx.insert(receptionistProfiles).values({ businessId, greeting: "Thanks for calling Bayside Roofing. How can I help with your roof today?", tone: "friendly", summary: "Roofing contractor", bookingPolicy: "Book inspections on weekdays.", transferMode: "none", transferNumber: "+13055550100" });
    await tx.insert(phoneNumbers).values({ businessId, e164: `+1305${String(now).slice(-7)}`, status: "active" });
    await tx.insert(lmcSettings).values({ tenantId: businessId, captureTokenHash: tokenHash(), config: {
      ownerEmail: "owner@example.invalid", fromEmail: "team@example.invalid", physicalAddress: "100 Main Street, Miami FL 33101", serviceAreaZips: ["33101", "33102"], serviceAreaCities: ["Miami"],
      services: [{ id: offered[0]!.id, name: "Roof inspection", aliases: [] }], emergencyKeywords: ["active leak"], emergencyText: "If you are in danger, please call 911 right away.",
      priceInformation: "", tone: "professional", confidenceThreshold: 0.8, tools: ["availability", "book", "handoff"], followups: { enabled: true, maxTouches: 3, delaysHours: [24, 48, 72], dailyCap: 100 },
    } });
    if (options.empty) return;

    await tx.insert(agentRules).values([
      { businessId, title: "Ask about active leaks first", content: "If water is coming in now, offer the earliest slot and take a message for the owner.", sortOrder: 0 },
      { businessId, title: "Never quote a price", content: "Say the estimate is free and happens on site.", sortOrder: 1 },
      { businessId, title: "Storm season message", content: "Mention that inspections may take two days to schedule.", sortOrder: 2, active: false },
    ]);
    await tx.insert(knowledgeSnippets).values([
      { businessId, title: "Service area", content: "We work in Miami-Dade, Broward and Palm Beach counties." },
      { businessId, title: "Warranty", content: "Ten years on labor for full replacements, two years on repairs." },
      { businessId, title: "Insurance claims", content: "We send photos and a written report that owners can pass to their insurer." },
    ]);
    const callers = await tx.insert(contacts).values(people.map((person, index) => ({ businessId, ...person, createdAt: new Date(now - (index + 1) * 2 * DAY) }))).returning({ id: contacts.id, name: contacts.name, phone: contacts.phone });
    contactId = callers[0]!.id;
    for (const [index, caller] of callers.entries()) {
      for (let repeat = 0; repeat < (index < 3 ? 3 : 1); repeat += 1) {
        const startedAt = new Date(now - index * 7 * HOUR - repeat * 3 * DAY - 40 * MINUTE);
        const booked = index % 3 === 0 && repeat === 0;
        const message = index % 3 === 1 && repeat === 0;
        const failed = index === 5 || index === 8;
        const conversationId = randomUUID();
        const id = randomUUID();
        const startsAt = new Date(now + (index + 1) * DAY);
        startsAt.setUTCHours(15 + (index % 4), 0, 0, 0);
        const seconds = 65 + index * 23;
        await tx.insert(conversations).values({ id: conversationId, businessId, contactId: caller.id, channel: "voice", currentIntent: message ? "message_taking" : null });
        await tx.insert(calls).values({ id, businessId, conversationId, contactId: caller.id, providerCallId: `fixture-${id}`, transport: "sip", status: failed ? "failed" : "completed", disposition: failed ? "failed" : booked ? "booked" : message ? "message_taking" : "completed", startedAt, endedAt: new Date(startedAt.getTime() + seconds * 1000), providerDurationSeconds: seconds });
        const summary = booked ? { kind: "booked", serviceName: offered[index % 3]!.name, startsAt: startsAt.toISOString() }
          : message ? { kind: "message_taking" } : { kind: "summary", summary: "Asked whether you work on tile roofs and how soon someone could come by." };
        await tx.insert(conversationSessions).values({ businessId, conversationId, callId: id, channel: "voice", startedAt, summaryKind: summary.kind, summary });
        await tx.insert(transcripts).values([
          { speaker: "assistant", text: "Thanks for calling Bayside Roofing. How can I help with your roof today?" },
          { speaker: "caller", text: "Hi, I have a stain on the ceiling and I think the roof is leaking." },
          { speaker: "assistant", text: "I'm sorry to hear that. Is water coming in right now?" },
          { speaker: "caller", text: "Not right now, but it got worse after the storm on Tuesday." },
        ].map((line, sequence) => ({ businessId, callId: id, sequence, final: true, ...line })));
        if (booked) await tx.insert(appointments).values({ businessId, contactId: caller.id, staffId: inspector!.id, serviceId: offered[index % 3]!.id, startsAt, endsAt: new Date(startsAt.getTime() + HOUR), timezone, sourceChannel: "voice", originCallId: id, serviceLocation: { line1: `${1200 + index} Coral Way`, city: "Miami", region: "FL", postalCode: "33145", country: "US" }, intakeAnswers: { issueDescription: "Stain on the bedroom ceiling" } });
        if (message && index < 8) await tx.insert(inboxItems).values({ businessId, kind: "voice_message", title: `Message from ${caller.name ?? caller.phone}`, body: `Callback: ${caller.phone}\nUrgency: ${index === 1 ? "urgent" : "normal"}\nPreferred callback: After 4 PM\nWants to know if the estimate can happen before the weekend.`, relatedCallId: id, createdAt: startedAt });
        if (index === 0 && repeat === 0) callId = id;
      }
    }
    const past = new Date(now - 6 * DAY);
    await tx.insert(appointments).values({ businessId, contactId: callers[9]!.id, staffId: inspector!.id, serviceId: offered[0]!.id, startsAt: past, endsAt: new Date(past.getTime() + HOUR), timezone, sourceChannel: "voice", status: "completed" });
    await tx.insert(leadOutcomes).values({ contactId: callers[10]!.id, businessId, outcome: "won", decidedByUserId: userId });

    const inquiries = [
      { name: "Alicia Monroe", subject: "Estimate for a new metal roof", status: "qualifying" }, { name: "Ben Okafor", subject: "Leak above the garage", status: "human_handoff" },
      { name: "Carla Jensen", subject: "Roof inspection before closing on a house", status: "booked" }, { name: "Dev Patel", subject: "Gutter replacement", status: "new" },
    ];
    for (const [index, inquiry] of inquiries.entries()) {
      const address = `${inquiry.name.split(" ")[0]!.toLowerCase()}@example.invalid`;
      const at = new Date(now - (index + 1) * 5 * HOUR);
      const [person] = await tx.insert(contacts).values({ businessId, name: inquiry.name, email: address, createdAt: at }).returning({ id: contacts.id });
      const [lead] = await tx.insert(lmcLeads).values({ tenantId: businessId, contactId: person!.id, email: address, ...inquiry, replyTokenHash: tokenHash(), lastInboundAt: at, qualification: { serviceType: "Roof inspection", zip: "33101" }, createdAt: at, updatedAt: at }).returning({ id: lmcLeads.id });
      await tx.insert(lmcMessages).values([
        { tenantId: businessId, leadId: lead!.id, direction: "lead", kind: "inbound", messageId: randomUUID(), toEmail: "team@example.invalid", subject: inquiry.subject, body: "Hi, we noticed a few loose shingles after the storm. Could someone take a look this week?", status: "received", createdAt: at },
        { tenantId: businessId, leadId: lead!.id, direction: "assistant", kind: "reply", messageId: randomUUID(), toEmail: address, subject: `Re: ${inquiry.subject}`, body: "Thanks for writing to Bayside Roofing. What is the ZIP code of the property?", status: "sent", createdAt: new Date(at.getTime() + MINUTE) },
      ]);
    }
  });
  return {
    email, password, businessId, callId, contactId,
    close: async () => {
      await database.db.delete(appointments).where(eq(appointments.businessId, businessId));
      await database.db.delete(businesses).where(eq(businesses.id, businessId));
      await database.db.delete(users).where(eq(users.id, userId));
      await database.pool.end();
    },
  };
}
