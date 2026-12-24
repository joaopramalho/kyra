import { and, count, desc, eq } from "drizzle-orm";

import { appointments, calls, contacts, conversations, enqueueOutbox, lmcLeads, messages, services, staff, withBusinessTransaction } from "@lobbystack/db";

import { requireBusinessAdmin, requireBusinessMembership } from "../authz";
import type { DomainContext } from "./context";
import { findSamePerson, loadLeadStatus } from "./leads";
import { redactLmcCapabilities } from "./lmc/redaction";
import { isTenantCapabilityEnabled } from "./tenant-capabilities";

export async function getContactDetail(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string },
) {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    const contact = (await tx.select().from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId))).limit(1))[0];
    if (!contact) return { contact: null, leadStatus: null, samePerson: null, emails: [], emailInbox: false, calls: [], messages: [], appointments: [], activityCounts: { calls: 0, messages: 0, appointments: 0, conversations: 0 } };
    const recentCalls = await tx.select({ id: calls.id, status: calls.status, disposition: calls.disposition, transport: calls.transport, startedAt: calls.startedAt, endedAt: calls.endedAt, providerDurationSeconds: calls.providerDurationSeconds }).from(calls).where(and(eq(calls.businessId, input.businessId), eq(calls.contactId, input.contactId))).orderBy(desc(calls.startedAt)).limit(25);
    const recentMessages = await tx.select({ id: messages.id, conversationId: messages.conversationId, direction: messages.direction, channel: messages.channel, body: messages.body, status: messages.status, createdAt: messages.createdAt }).from(messages).innerJoin(conversations, and(eq(conversations.id, messages.conversationId), eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId))).where(eq(messages.businessId, input.businessId)).orderBy(desc(messages.createdAt)).limit(50);
    const recentAppointments = await tx.select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, timezone: appointments.timezone, status: appointments.status, sourceChannel: appointments.sourceChannel, calendarSyncState: appointments.calendarSyncState, serviceName: services.name, staffName: staff.name }).from(appointments).innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.businessId, input.businessId))).innerJoin(staff, and(eq(staff.id, appointments.staffId), eq(staff.businessId, input.businessId))).where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId))).orderBy(desc(appointments.startsAt)).limit(25);
    const callCount = await tx.select({ count: count() }).from(calls).where(and(eq(calls.businessId, input.businessId), eq(calls.contactId, input.contactId)));
    const messageCount = await tx.select({ count: count() }).from(messages).innerJoin(conversations, and(eq(conversations.id, messages.conversationId), eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId))).where(eq(messages.businessId, input.businessId));
    const appointmentCount = await tx.select({ count: count() }).from(appointments).where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId)));
    const conversationCount = await tx.select({ count: count() }).from(conversations).where(and(eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId)));
    const emails = await tx.select({ id: lmcLeads.id, subject: lmcLeads.subject, status: lmcLeads.status, receivedAt: lmcLeads.lastInboundAt, createdAt: lmcLeads.createdAt }).from(lmcLeads).where(and(eq(lmcLeads.tenantId, input.businessId), eq(lmcLeads.contactId, input.contactId))).orderBy(desc(lmcLeads.createdAt)).limit(25);
    const leadStatus = await loadLeadStatus(tx, input);
    const samePerson = await findSamePerson(tx, { businessId: input.businessId, contact });
    const emailInbox = await isTenantCapabilityEnabled(tx, input.businessId, "email_automation");
    return { contact, leadStatus, samePerson, emails: emails.map((email) => ({ ...email, subject: redactLmcCapabilities(email.subject) })), emailInbox, calls: recentCalls, messages: recentMessages, appointments: recentAppointments, activityCounts: { calls: Number(callCount[0]?.count ?? 0), messages: Number(messageCount[0]?.count ?? 0), appointments: Number(appointmentCount[0]?.count ?? 0), conversations: Number(conversationCount[0]?.count ?? 0) } };
  });
}

/** The dashboard can delete standalone contacts; linked history must remain intact. */
export async function deleteContact(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async tx => {
    await requireBusinessAdmin(tx, input);
    const contact = (await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId))).limit(1).for("update"))[0];
    if (!contact) return false;
    const linkedCalls = await tx.select({ id: calls.id }).from(calls).where(and(eq(calls.businessId, input.businessId), eq(calls.contactId, input.contactId))).limit(1);
    const linkedConversations = await tx.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.businessId, input.businessId), eq(conversations.contactId, input.contactId))).limit(1);
    const linkedAppointments = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.businessId, input.businessId), eq(appointments.contactId, input.contactId))).limit(1);
    // Deleting the contact would also delete their emails.
    const linkedEmails = await tx.select({ id: lmcLeads.id }).from(lmcLeads).where(and(eq(lmcLeads.tenantId, input.businessId), eq(lmcLeads.contactId, input.contactId))).limit(1);
    if (linkedEmails.length || linkedCalls.length || linkedConversations.length || linkedAppointments.length) {
      throw Object.assign(new Error("This contact can't be deleted because it still has linked conversations or appointments."), { status: 409 });
    }
    await tx.delete(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId)));
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "contact", aggregateId: input.contactId, dedupeKey: `contact:${input.contactId}:deleted`, payload: { type: "conversation.updated", entityId: input.contactId } });
    return true;
  });
}

/** Explicit anonymization preserves referentially valid appointment and audit history. */
export async function anonymizeContact(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    const phone = `deleted-${input.contactId.replaceAll("-", "").slice(0, 24)}`;
    const changed = await tx.update(contacts).set({ name: "Deleted contact", phone, email: null, timezone: null, preferredLocale: null, smsConsentStatus: "opted_out", smsConsentUpdatedAt: new Date(), smsConsentSource: "operator_anonymization", operatorBlockedAt: new Date(), updatedAt: new Date() }).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId))).returning({ id: contacts.id });
    if (!changed.length) return false;
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "contact", aggregateId: input.contactId, dedupeKey: `contact:${input.contactId}:anonymized:${Date.now()}`, payload: { type: "conversation.updated", entityId: input.contactId } });
    return true;
  });
}
