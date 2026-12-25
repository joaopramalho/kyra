import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appointments, businesses, businessMemberships, calls, contacts, conversations, createDatabaseClient, inboxItems, leadOutcomes, lmcLeads, lmcMessages, services, staff, users } from "@lobbystack/db";

import { deleteContact, getContactDetail, updateContactDetails } from "./contacts";
import { combineContacts, listContacts, setLeadOutcome } from "./leads";

const testUrl = process.env.LOBBYSTACK_RELIABILITY_TEST_DATABASE_URL;
if (testUrl) {
  const url = new URL(testUrl);
  if (process.env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname) || !/test/i.test(url.pathname)) throw new Error("Lead tests require an isolated local test database.");
}
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);

describe.skipIf(!testUrl)("one lead list against isolated PostgreSQL", () => {
  let admin: ReturnType<typeof createDatabaseClient>;
  let app: ReturnType<typeof createDatabaseClient>;
  const businessIds: string[] = [], userIds: string[] = [];
  beforeAll(() => {
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: testUrl! });
    app = createDatabaseClient("lobbystack_app");
  });
  afterAll(async () => {
    for (const id of businessIds) {
      await admin.db.delete(lmcLeads).where(eq(lmcLeads.tenantId, id));
      await admin.db.delete(appointments).where(eq(appointments.businessId, id));
      await admin.db.delete(businesses).where(eq(businesses.id, id));
    }
    for (const id of userIds) await admin.db.delete(users).where(eq(users.id, id));
    await Promise.all([admin, app].map((client) => client?.pool.end()));
  });

  async function workspace() {
    const businessId = randomUUID(); businessIds.push(businessId);
    await admin.db.insert(businesses).values({ id: businessId, slug: businessId, name: "Lead fixture", timezone: "UTC", businessType: "test", status: "active" });
    const member = async (role: "business_owner" | "scheduler" | "viewer") => {
      const id = randomUUID(); userIds.push(id);
      await admin.db.insert(users).values({ id, email: `${id}@leads.invalid`, normalizedEmail: `${id}@leads.invalid` });
      await admin.db.insert(businessMemberships).values({ businessId, userId: id, role, status: "active" });
      return id;
    };
    const userId = await member("business_owner");
    const [person] = await admin.db.insert(staff).values({ businessId, name: "Sam", timezone: "UTC" }).returning({ id: staff.id });
    const [service] = await admin.db.insert(services).values({ businessId, name: "AC repair", slug: "ac-repair", durationMinutes: 60 }).returning({ id: services.id });
    const contact = async (values: Partial<typeof contacts.$inferInsert> = {}) =>
      (await admin.db.insert(contacts).values({ businessId, createdAt: ago(200), ...values }).returning({ id: contacts.id }))[0]!.id;
    const call = async (contactId: string, startedAt = ago(5), values: Partial<typeof calls.$inferInsert> = {}) =>
      (await admin.db.insert(calls).values({ businessId, contactId, provider: "openai_live", providerCallId: randomUUID(), transport: "voice", status: "completed", startedAt, ...values }).returning({ id: calls.id }))[0]!.id;
    const visit = async (contactId: string, startsAt: Date, status = "confirmed") => {
      await admin.db.insert(appointments).values({ businessId, contactId, staffId: person!.id, serviceId: service!.id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), timezone: "UTC", status, sourceChannel: "voice" });
    };
    const task = async (relatedCallId: string, status = "open") => { await admin.db.insert(inboxItems).values({ businessId, kind: "voice_message", title: "Call back", body: "Please call", relatedCallId, status }); };
    const email = async (contactId: string, body: string, values: Partial<typeof lmcLeads.$inferInsert> = {}) => {
      const [lead] = await admin.db.insert(lmcLeads).values({ tenantId: businessId, contactId, email: "tom@example.invalid", subject: "Broken AC", replyTokenHash: createHash("sha256").update(randomUUID()).digest("hex"), lastInboundAt: ago(3), ...values }).returning({ id: lmcLeads.id });
      await admin.db.insert(lmcMessages).values({ tenantId: businessId, leadId: lead!.id, direction: "lead", kind: "inbound", messageId: `<${randomUUID()}@test.invalid>`, toEmail: "in@example.invalid", subject: "Broken AC", body, status: "received" });
      return lead!.id;
    };
    const context = { db: app.db }; const actor = { userId, businessId };
    const status = async (id: string) => (await listContacts(context, { ...actor, limit: 100 })).contacts.find((row) => row.id === id)?.status;
    return { context, actor, member, contact, call, visit, task, email, status };
  }

  it("gives everyone who got in touch a status that follows what happened", async () => {
    const w = await workspace();
    const asked = await w.contact({ phone: "+13055550101" }); await w.call(asked);
    const waiting = await w.contact({ phone: "+13055550102" }); await w.task(await w.call(waiting));
    const handled = await w.contact({ phone: "+13055550103" }); await w.task(await w.call(handled), "done");
    const booked = await w.contact({ phone: "+13055550104" }); await w.call(booked); await w.visit(booked, ago(-24));
    const canceled = await w.contact({ phone: "+13055550105" }); await w.call(canceled); await w.visit(canceled, ago(-24), "canceled");
    const returning = await w.contact({ phone: "+13055550106" }); await w.visit(returning, ago(100)); await w.call(returning);
    const blocked = await w.contact({ phone: "+13055550107", operatorBlockedAt: ago(1) }); await w.call(blocked);
    const emailed = await w.contact({ email: "a@example.invalid" }); await w.email(emailed, "Hello");
    const emailWaiting = await w.contact({ email: "b@example.invalid" }); await w.email(emailWaiting, "Hello", { status: "human_handoff" });
    const declined = await w.contact({ email: "c@example.invalid" }); await w.email(declined, "Hello", { status: "declined" });
    const hidden = await w.contact(); await w.call(hidden);
    const demo = await w.contact(); await w.call(demo, ago(5), { sessionPurpose: "prospect_demo", transport: "web_voice" });
    const empty = await w.contact();

    const list = await listContacts(w.context, { ...w.actor, limit: 100 });
    const byId = Object.fromEntries(list.contacts.map((row) => [row.id, row.status]));
    expect(byId).toEqual({ [asked]: "open", [waiting]: "needs_reply", [handled]: "open", [booked]: "booked", [canceled]: "open", [returning]: "open", [blocked]: "blocked", [emailed]: "open", [emailWaiting]: "needs_reply", [declined]: "lost", [hidden]: "open" });
    expect(byId[demo]).toBeUndefined(); expect(byId[empty]).toBeUndefined();
    expect(list.counts).toEqual({ all: 11, needs_reply: 2, open: 6, booked: 1, won: 0, lost: 1, blocked: 1 });
    expect(list.recent).toEqual({ added: 10, booked: 2 });
    expect(list.pagination).toMatchObject({ total: 11, hasNext: false });

    const filtered = await listContacts(w.context, { ...w.actor, status: "needs_reply", limit: 1 });
    expect(filtered.contacts).toHaveLength(1);
    expect(filtered.pagination).toMatchObject({ total: 2, hasNext: true });
    expect((await listContacts(w.context, { ...w.actor, search: "(305) 555-0104" })).contacts.map((row) => row.id)).toEqual([booked]);
    await expect(listContacts(w.context, { ...w.actor, status: "anything" })).rejects.toMatchObject({ status: 400 });
  });

  it("keeps the owner's verdict until the person gets in touch again", async () => {
    const w = await workspace();
    const id = await w.contact({ phone: "+13055550111" }); await w.task(await w.call(id));
    const change = (outcome: "won" | "lost" | null, userId = w.actor.userId) => setLeadOutcome(w.context, { ...w.actor, userId, contactId: id, outcome });
    await expect(change("won")).resolves.toBe("won");
    await expect(change("lost")).resolves.toBe("lost");
    await expect(change(null)).resolves.toBe("needs_reply");
    await expect(change("won", await w.member("scheduler"))).resolves.toBe("won");
    await expect(change("lost", await w.member("viewer"))).rejects.toThrow();
    await w.call(id, new Date(Date.now() + 1_000));
    expect(await w.status(id)).toBe("needs_reply");
  });

  it("suggests, but never assumes, that a caller and an emailer are the same person", async () => {
    const w = await workspace();
    const caller = await w.contact({ phone: "+13055550121", name: "Tom" }); await w.call(caller);
    const emailer = await w.contact({ email: "tom@example.invalid", name: "Tom" }); const leadId = await w.email(emailer, "My AC died. Call me at (305) 555-0121 please.");
    const stranger = await w.contact({ email: "other@example.invalid", name: "Tom" }); await w.email(stranger, "Hi", { email: "other@example.invalid" });
    const detail = (contactId: string) => getContactDetail(w.context, { ...w.actor, contactId });
    expect((await detail(caller)).samePerson).toMatchObject({ id: emailer, reason: "phone" });
    expect((await detail(emailer)).samePerson).toMatchObject({ id: caller, reason: "phone" });
    expect((await detail(stranger)).samePerson).toBeNull();
    expect((await listContacts(w.context, w.actor)).contacts).toHaveLength(3);

    await setLeadOutcome(w.context, { ...w.actor, contactId: emailer, outcome: "won" });
    await expect(combineContacts(w.context, { ...w.actor, userId: await w.member("scheduler"), contactId: caller, otherContactId: emailer })).rejects.toThrow();
    await expect(combineContacts(w.context, { ...w.actor, contactId: emailer, otherContactId: caller })).resolves.toBe(caller);
    const list = (await listContacts(w.context, w.actor)).contacts;
    expect(list).toHaveLength(2);
    expect(list.find((row) => row.id === caller)).toMatchObject({ email: "tom@example.invalid", phone: "+13055550121", sources: ["call", "email"], status: "won", lastEmailSubject: "Broken AC" });
    expect(await detail(caller)).toMatchObject({ samePerson: null, emails: [{ id: leadId }], activityCounts: { calls: 1 } });
    expect((await detail(emailer)).contact).toBeNull();
    await expect(combineContacts(w.context, { ...w.actor, contactId: caller, otherContactId: stranger })).rejects.toMatchObject({ status: 409 });
  });

  it("matches by full name, and moves visits and conversations when combining", async () => {
    const w = await workspace();
    const caller = await w.contact({ phone: "+13055550131", name: "Ana  Lopez" }); await w.call(caller);
    const emailer = await w.contact({ email: "ana@example.invalid", name: "ana lopez" });
    await w.visit(emailer, ago(-48));
    await admin.db.insert(conversations).values({ businessId: w.actor.businessId, contactId: emailer, channel: "web_chat" });
    expect((await getContactDetail(w.context, { ...w.actor, contactId: caller })).samePerson).toMatchObject({ id: emailer, reason: "name" });
    await combineContacts(w.context, { ...w.actor, contactId: caller, otherContactId: emailer });
    expect(await getContactDetail(w.context, { ...w.actor, contactId: caller })).toMatchObject({ leadStatus: "booked", activityCounts: { appointments: 1, conversations: 1 } });
  });

  it("corrects details and keeps notes, which only this business can read", async () => {
    const w = await workspace(); const other = await workspace();
    const caller = await w.contact({ phone: "+13055550151", name: "Jon" }); await w.call(caller);
    const blank = { name: null, email: null, notes: null };
    const save = (values: Partial<{ name: string | null; email: string | null; notes: string | null }>, actor = w.actor, contactId = caller) => updateContactDetails(w.context, { ...actor, contactId, ...blank, ...values });
    const detail = async (contactId = caller) => await getContactDetail(w.context, { ...w.actor, contactId });
    await expect(save({ name: "John", notes: "Gray gate" }, { ...w.actor, userId: await w.member("scheduler") })).resolves.toBe(true);
    expect(await detail()).toMatchObject({ contact: { name: "John", phone: "+13055550151", email: null }, notes: "Gray gate" });
    await expect(save({ name: "Nope" }, { ...w.actor, userId: await w.member("viewer") })).rejects.toThrow();
    await expect(save({ name: "Nope", notes: "Nope" }, other.actor)).resolves.toBe(false);
    expect(await detail()).toMatchObject({ contact: { name: "John" }, notes: "Gray gate" });

    // An emailer keeps an address, and combining the two keeps both notes.
    const emailer = await w.contact({ email: "john@example.invalid" });
    await expect(save({ name: "John" }, w.actor, emailer)).rejects.toMatchObject({ status: 400 });
    await expect(save({ name: "John", email: "john@example.invalid", notes: "Prefers mornings" }, w.actor, emailer)).resolves.toBe(true);
    await combineContacts(w.context, { ...w.actor, contactId: caller, otherContactId: emailer });
    expect(await detail()).toMatchObject({ notes: "Gray gate\n\nPrefers mornings" });
    await save({ name: "John", email: "john@example.invalid" });
    expect((await detail()).notes).toBeNull();
  });

  it("takes a caller off the list, keeps their history, and lists them again when they get in touch", async () => {
    const w = await workspace();
    const id = await w.contact({ phone: "+13055550161", name: "Test caller" });
    await w.call(id); await w.visit(id, ago(3));
    const other = await w.contact({ phone: "+13055550162" });
    await expect(deleteContact(w.context, { ...w.actor, userId: await w.member("scheduler"), contactId: id })).rejects.toThrow();
    await expect(deleteContact(w.context, { ...w.actor, contactId: id })).resolves.toBe("removed");

    const list = await listContacts(w.context, { ...w.actor, limit: 100 });
    expect(list.contacts.map((row) => row.id)).toEqual([other]);
    expect(list).toMatchObject({ counts: { all: 1 }, pagination: { total: 1 } });
    expect((await listContacts(w.context, { ...w.actor, search: "Test caller" })).contacts).toEqual([]);
    // Opening the person from an old call still works.
    expect(await getContactDetail(w.context, { ...w.actor, contactId: id })).toMatchObject({ leadStatus: "removed", activityCounts: { calls: 1, appointments: 1 } });

    await w.call(id, new Date(Date.now() + 1_000));
    expect(await w.status(id)).toBe("open");
  });

  it("lists a removed person again when they are restored or booked", async () => {
    const w = await workspace();
    const restored = await w.contact({ phone: "+13055550163" }); await w.call(restored);
    const booked = await w.contact({ phone: "+13055550164" }); await w.call(booked);
    for (const contactId of [restored, booked]) await deleteContact(w.context, { ...w.actor, contactId });
    expect([await w.status(restored), await w.status(booked)]).toEqual([undefined, undefined]);
    await setLeadOutcome(w.context, { ...w.actor, contactId: restored, outcome: null });
    await w.visit(booked, new Date(Date.now() + 86_400_000));
    expect([await w.status(restored), await w.status(booked)]).toEqual(["open", "booked"]);
  });

  it("keeps a blocked person blocked when they are taken off the list", async () => {
    const w = await workspace();
    const id = await w.contact({ phone: "+13055550165", operatorBlockedAt: ago(1) }); await w.call(id);
    await deleteContact(w.context, { ...w.actor, contactId: id });
    expect(await w.status(id)).toBeUndefined();
    expect((await getContactDetail(w.context, { ...w.actor, contactId: id })).contact?.operatorBlockedAt).not.toBeNull();
    await w.call(id, new Date(Date.now() + 1_000));
    expect(await w.status(id)).toBe("blocked");
  });

  it("deletes a person with no history, and never another business's", async () => {
    const w = await workspace(); const other = await workspace();
    const id = await w.contact({ phone: "+13055550166" });
    await expect(deleteContact(other.context, { ...other.actor, contactId: id })).resolves.toBeNull();
    await expect(deleteContact(w.context, { ...w.actor, contactId: id })).resolves.toBe("deleted");
    expect(await admin.db.select().from(contacts).where(eq(contacts.id, id))).toEqual([]);
  });

  it("keeps the emails of someone taken off the list, and lists them again once combined", async () => {
    const w = await workspace();
    const emailer = await w.contact({ email: "tom@example.invalid" }); await w.email(emailer, "Hello");
    await expect(deleteContact(w.context, { ...w.actor, contactId: emailer })).resolves.toBe("removed");
    expect(await admin.db.select().from(lmcLeads).where(eq(lmcLeads.contactId, emailer))).toHaveLength(1);
    const caller = await w.contact({ phone: "+13055550167" }); await w.call(caller);
    await combineContacts(w.context, { ...w.actor, contactId: caller, otherContactId: emailer });
    expect(await w.status(caller)).toBe("open");
  });

  it("keeps businesses apart", async () => {
    const one = await workspace(); const two = await workspace();
    const mine = await one.contact({ phone: "+13055550141" }); const theirs = await two.contact({ email: "x@example.invalid" });
    await expect(listContacts(one.context, { ...one.actor, businessId: two.actor.businessId })).rejects.toThrow();
    await expect(setLeadOutcome(one.context, { ...one.actor, contactId: theirs, outcome: "won" })).resolves.toBeNull();
    await expect(combineContacts(one.context, { ...one.actor, contactId: mine, otherContactId: theirs })).resolves.toBeNull();
    expect(await admin.db.select().from(leadOutcomes).where(eq(leadOutcomes.contactId, theirs))).toEqual([]);
    expect(await two.status(theirs)).toBe("open");
  });
});
