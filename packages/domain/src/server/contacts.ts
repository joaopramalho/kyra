import { and,count,desc,eq } from "drizzle-orm";

import { appointments,auditLogs,calls,contactNotes,contacts,conversations,enqueueOutbox,leadOutcomes,lmcLeads,messages,services,staff,withBusinessTransaction } from "@lobbystack/db";

import { requireBusinessAdmin,requireBusinessMembership } from "../authz";
import type { DomainContext } from "./context";
import { findSamePerson,loadLeadStatus } from "./leads";
import { redactLmcCapabilities } from "./lmc/redaction";
import { isTenantCapabilityEnabled } from "./tenant-capabilities";

export async function getContactDetail(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string },
) {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    const contact = (await tx.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId))).limit(1))[0];
    if (!contact) return { contact: null, notes: null, leadStatus: null, samePerson: null, emails: [], emailInbox: false, calls: [], messages: [], appointments: [], activityCounts: { calls: 0, messages: 0, appointments: 0, conversations: 0 } };
    const recentCalls = await tx.select({ id: calls.id, status: calls.status, disposition: calls.disposition, transport: calls.transport, startedAt: calls.startedAt, endedAt: calls.endedAt, providerDurationSeconds: calls.providerDurationSeconds }).from(calls).where(and(eq(calls.businessId, input.businessId), eq(calls.contactId, input.contactId))).orderBy(desc(calls.startedAt)).limit(25);
    const recentMessages = await tx.select({ id: messages.id, conversationId: messages.conversationId, direction: messages.direction, channel: messages.channel, body: messages.body, status: messages.status, createdAt: messages.createdAt }).from(messages).innerJoin(conversations, and(eq(conversations.id, messages.conversationId), eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId))).where(eq(messages.businessId, input.businessId)).orderBy(desc(messages.createdAt)).limit(50);
    const recentAppointments = await tx.select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, timezone: appointments.timezone, status: appointments.status, sourceChannel: appointments.sourceChannel, calendarSyncState: appointments.calendarSyncState, serviceName: services.name, staffName: staff.name }).from(appointments).innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.businessId, input.businessId))).innerJoin(staff, and(eq(staff.id, appointments.staffId), eq(staff.businessId, input.businessId))).where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId))).orderBy(desc(appointments.startsAt)).limit(25);
    const callCount = await tx.select({ count: count() }).from(calls).where(and(eq(calls.businessId, input.businessId), eq(calls.contactId, input.contactId)));
    const messageCount = await tx.select({ count: count() }).from(messages).innerJoin(conversations, and(eq(conversations.id, messages.conversationId), eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId))).where(eq(messages.businessId, input.businessId));
    const appointmentCount = await tx.select({ count: count() }).from(appointments).where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId)));
    const conversationCount = await tx.select({ count: count() }).from(conversations).where(and(eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId)));
    const emails = await tx.select({ id: lmcLeads.id, subject: lmcLeads.subject, status: lmcLeads.status, receivedAt: lmcLeads.lastInboundAt, createdAt: lmcLeads.createdAt }).from(lmcLeads).where(and(eq(lmcLeads.tenantId, input.businessId), eq(lmcLeads.contactId, input.contactId))).orderBy(desc(lmcLeads.createdAt)).limit(25);
    const [notes] = await tx.select({ body: contactNotes.body }).from(contactNotes).where(and(eq(contactNotes.contactId, input.contactId), eq(contactNotes.businessId, input.businessId))).limit(1);
    const leadStatus = await loadLeadStatus(tx, input);
    const samePerson = await findSamePerson(tx, { businessId: input.businessId, contact });
    const emailInbox = await isTenantCapabilityEnabled(tx, input.businessId, "email_automation");
    return { contact, notes: notes?.body ?? null, leadStatus, samePerson, emails: emails.map((email) => ({ ...email, subject: redactLmcCapabilities(email.subject) })), emailInbox, calls: recentCalls, messages: recentMessages, appointments: recentAppointments, activityCounts: { calls: Number(callCount[0]?.count ?? 0), messages: Number(messageCount[0]?.count ?? 0), appointments: Number(appointmentCount[0]?.count ?? 0), conversations: Number(conversationCount[0]?.count ?? 0) } };
  });
}

/**
 * Corrects what the receptionist heard, and keeps the team's own notes. The
 * phone number stays as it is: it identifies the caller.
 */
export async function updateContactDetails(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string; name: string | null; email: string | null; notes: string | null },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, { ...input, minimumRole: "scheduler" });
    const target = and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId));
    const [contact] = await tx.select({ name: contacts.name, email: contacts.email, phone: contacts.phone }).from(contacts).where(target).limit(1).for("update");
    if (!contact) return false;
    // A record with nothing to recognize it by would disappear from the list.
    if (!contact.phone && !input.email) throw Object.assign(new Error("This contact has no phone number, so it needs an email address."), { status: 400, code: "email_required" });
    const now = new Date();
    const changed = (["name", "email"] as const).filter((field) => contact[field] !== input[field]);
    if (changed.length) {
      await tx.update(contacts).set({ name: input.name, email: input.email, updatedAt: now }).where(target);
      await tx.insert(auditLogs).values({ businessId: input.businessId, actorUserId: input.userId, eventType: "contact.details_updated", entityType: "contact", entityId: input.contactId, payload: { fields: changed } });
    }
    if (input.notes) {
      const note = { body: input.notes, updatedByUserId: input.userId, updatedAt: now };
      await tx.insert(contactNotes).values({ contactId: input.contactId, businessId: input.businessId, ...note }).onConflictDoUpdate({ target: contactNotes.contactId, set: note });
    } else {
      await tx.delete(contactNotes).where(and(eq(contactNotes.contactId, input.contactId), eq(contactNotes.businessId, input.businessId)));
    }
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "contact", aggregateId: input.contactId, dedupeKey: `contact:${input.contactId}:details:${now.getTime()}`, payload: { type: "conversation.updated", entityId: input.contactId } });
    return true;
  });
}

/**
 * Takes a person off the lead list. Someone with calls, messages, visits or
 * emails is only hidden, so that history stays whole; they return if they get
 * in touch again. A record with nothing attached is deleted.
 */
export async function deleteContact(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string },
): Promise<"deleted" | "removed" | null> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async tx => {
    await requireBusinessAdmin(tx, input);
    const contact = (await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId))).limit(1).for("update"))[0];
    if (!contact) return null;
    const linkedCalls = await tx.select({ id: calls.id }).from(calls).where(and(eq(calls.businessId, input.businessId), eq(calls.contactId, input.contactId))).limit(1);
    const linkedConversations = await tx.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId))).limit(1);
    const linkedAppointments = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId))).limit(1);
    // Deleting the contact would also delete their emails.
    const linkedEmails = await tx.select({ id: lmcLeads.id }).from(lmcLeads).where(and(eq(lmcLeads.tenantId, input.businessId), eq(lmcLeads.contactId, input.contactId))).limit(1);
    const hasHistory = Boolean(linkedEmails.length || linkedCalls.length || linkedConversations.length || linkedAppointments.length);
    if (hasHistory) {
      const removal = { outcome: "removed" as const, decidedByUserId: input.userId, decidedAt: new Date() };
      await tx.insert(leadOutcomes).values({ contactId: input.contactId, businessId: input.businessId, ...removal }).onConflictDoUpdate({ target: leadOutcomes.contactId, set: removal });
      await tx.insert(auditLogs).values({ businessId: input.businessId, actorUserId: input.userId, eventType: "contact.removed_from_leads", entityType: "contact", entityId: input.contactId, payload: {} });
    } else {
      await tx.delete(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId)));
    }
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "contact", aggregateId: input.contactId, dedupeKey: `contact:${input.contactId}:${hasHistory ? `removed:${Date.now()}` : "deleted"}`, payload: { type: "conversation.updated", entityId: input.contactId } });
    return hasHistory ? "removed" : "deleted";
  });
}
