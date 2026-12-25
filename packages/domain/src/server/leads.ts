import { and, eq, ne, isNull, isNotNull, sql, type SQL } from "drizzle-orm";
import {
  appointments, appointmentChangeVerifications, calls, contactNotes, contacts, conversations, enqueueOutbox, invoices, leadOutcomes,
  lmcLeads, missedCalls, quotes, widgetVisitors, withBusinessTransaction, type DatabaseTransaction,
} from "@lobbystack/db";

import { requireBusinessAdmin, requireBusinessMembership } from "../authz";
import { resolveCallOutcome, type CallOutcome } from "./callOutcome";
import type { DomainContext } from "./context";
import { redactLmcCapabilities } from "./lmc/redaction";

/** `open` got in touch but has no appointment yet. `removed` was taken off the list and is only seen by opening the person. */
export type LeadStatus = "needs_reply" | "open" | "booked" | "won" | "lost" | "blocked" | "removed";
export type LeadSource = "call" | "sms" | "web_chat" | "email";
type ListedStatus = Exclude<LeadStatus, "removed">;
const leadStatuses: ReadonlySet<string> = new Set<ListedStatus>(["needs_reply", "open", "booked", "won", "lost", "blocked"]);

export type LeadRow = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  operatorBlockedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastInteractionAt: string;
  status: LeadStatus;
  sources: LeadSource[];
  callCount: number;
  messageCount: number;
  appointmentCount: number;
  lastCall: { outcome: CallOutcome; disposition: string | null } | null;
  lastEmailSubject: string | null;
};

/** Matches the check on contact_notes.body. */
export const MAX_CONTACT_NOTES = 4000;

class LeadError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/**
 * One row per person, whichever way they got in touch. The status is worked out
 * from what happened, so it can't drift from the calls, visits and emails.
 * A verdict or a visit only counts until the person gets in touch again.
 * A removed person also comes back when someone books them a visit.
 */
function peopleQuery(businessId: string, contactId?: string): SQL {
  const one = contactId ? sql`and contact_id = ${contactId}::uuid` : sql``;
  return sql`
    with person_calls as (
      select contact_id, count(*)::int as total, max(started_at) as last_at
      from calls
      where business_id = ${businessId}::uuid and coalesce(session_purpose, '') not in ('prospect_demo', 'evaluation') ${one}
      group by contact_id
    ), person_messages as (
      select c.contact_id, count(*)::int as total, max(m.created_at) as last_at,
        max(m.created_at) filter (where m.direction = 'inbound') as last_inbound_at,
        bool_or(m.channel = 'sms') as sms, bool_or(m.channel = 'web_chat') as web_chat
      from messages m join conversations c on c.id = m.conversation_id and c.business_id = m.business_id
      where m.business_id = ${businessId}::uuid ${contactId ? sql`and c.contact_id = ${contactId}::uuid` : sql``}
      group by c.contact_id
    ), person_visits as (
      select contact_id, count(*)::int as total,
        max(starts_at) filter (where starts_at <= now()) as last_at,
        max(ends_at) filter (where status not like 'cancel%') as kept_until,
        max(created_at) as booked_at
      from appointments where business_id = ${businessId}::uuid ${one}
      group by contact_id
    ), person_tasks as (
      select c.contact_id, max(i.created_at) as last_at
      from inbox_items i join calls c on c.id = i.related_call_id and c.business_id = i.business_id
      where i.business_id = ${businessId}::uuid and i.kind = 'voice_message' and i.status = 'open'
      group by c.contact_id
    ), person_emails as (
      select contact_id, max(coalesce(last_inbound_at, created_at)) as last_at,
        bool_or(status = 'human_handoff') as waiting,
        (array_agg(status order by coalesce(last_inbound_at, created_at) desc))[1] as last_status,
        (array_agg(subject order by coalesce(last_inbound_at, created_at) desc))[1] as last_subject
      from lmc_leads where tenant_id = ${businessId}::uuid ${one}
      group by contact_id
    ), activity as (
      select p.id, p.name, p.phone, p.email, p.operator_blocked_at, p.created_at, p.updated_at,
        coalesce(k.total, 0) as call_count, coalesce(m.total, 0) as message_count, coalesce(v.total, 0) as appointment_count,
        array_remove(array[
          case when k.total > 0 then 'call' end, case when m.sms then 'sms' end,
          case when m.web_chat then 'web_chat' end, case when e.last_at is not null then 'email' end
        ], null) as sources,
        greatest(p.created_at, k.last_at, m.last_at, v.last_at, e.last_at) as last_interaction_at,
        greatest(p.created_at, k.last_at, m.last_inbound_at, e.last_at) as last_inbound_at,
        t.last_at as task_at, coalesce(e.waiting, false) as email_waiting,
        e.last_at as email_at, e.last_status as email_status, e.last_subject as email_subject,
        v.kept_until, v.booked_at, o.outcome, o.decided_at
      from contacts p
      left join person_calls k on k.contact_id = p.id
      left join person_messages m on m.contact_id = p.id
      left join person_visits v on v.contact_id = p.id
      left join person_tasks t on t.contact_id = p.id
      left join person_emails e on e.contact_id = p.id
      left join lead_outcomes o on o.contact_id = p.id and o.business_id = p.business_id
      where p.business_id = ${businessId}::uuid ${contactId ? sql`and p.id = ${contactId}::uuid` : sql``}
        -- Sales demos, test calls and browser callers who became someone else leave an empty record.
        and (p.name is not null or p.phone is not null or p.email is not null or k.total > 0 or m.total > 0 or v.total > 0)
    ), people as (
      select activity.*, case
        when outcome = 'removed' and decided_at >= greatest(last_inbound_at, task_at, booked_at) then 'removed'
        when operator_blocked_at is not null then 'blocked'
        when outcome <> 'removed' and decided_at >= greatest(last_inbound_at, task_at) then outcome
        when task_at is not null or email_waiting then 'needs_reply'
        when kept_until >= last_inbound_at then 'booked'
        when email_status in ('declined', 'opted_out', 'suppressed') and email_at >= last_inbound_at then 'lost'
        else 'open'
      end as lead_status
      from activity
    )`;
}

export async function listContacts(
  context: DomainContext,
  input: { userId: string; businessId: string; search?: string; status?: string; limit?: number; offset?: number },
): Promise<{
  contacts: LeadRow[];
  counts: Record<ListedStatus | "all", number>;
  recent: { added: number; booked: number };
  pagination: { limit: number; offset: number; total: number; hasNext: boolean };
}> {
  if (input.status && !leadStatuses.has(input.status)) throw new LeadError("Unknown lead status.", 400);
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50) || 50, 1), 100);
    const offset = Math.max(Math.trunc(input.offset ?? 0) || 0, 0);
    const search = input.search?.trim();
    const pattern = `%${search}%`;
    // People type numbers the way they read them, so compare digits too.
    const digits = search && /^[\d\s()+.-]+$/.test(search) ? search.replace(/\D/g, "") : "";
    const matches = search
      ? sql`(name ilike ${pattern} or phone ilike ${pattern} or email ilike ${pattern} ${digits.length >= 3 ? sql`or phone like ${`%${digits}%`}` : sql``})`
      : sql`true`;
    const people = peopleQuery(input.businessId);
    const { rows } = await tx.execute<Record<string, unknown>>(sql`${people}
      select people.*, last_call.disposition, last_call.summary as call_summary, last_call.id as last_call_id
      from (select * from people where lead_status <> 'removed' and ${matches} ${input.status ? sql`and lead_status = ${input.status}` : sql``}
        order by last_interaction_at desc, id limit ${limit + 1} offset ${offset}) people
      left join lateral (
        select c.id, c.disposition, s.summary from calls c
        left join conversation_sessions s on s.call_id = c.id and s.business_id = c.business_id
        where c.business_id = ${input.businessId}::uuid and c.contact_id = people.id and coalesce(c.session_purpose, '') not in ('prospect_demo', 'evaluation')
        order by c.started_at desc limit 1
      ) last_call on true
      order by people.last_interaction_at desc, people.id`);
    const grouped = await tx.execute<{ status: ListedStatus; total: number; matched: number; added: number; booked: number }>(sql`${people}
      select lead_status as status, count(*)::int as total, count(*) filter (where ${matches})::int as matched,
        count(*) filter (where created_at >= now() - interval '30 days')::int as added,
        count(*) filter (where created_at >= now() - interval '30 days' and kept_until is not null)::int as booked
      from people where lead_status <> 'removed' group by lead_status`);
    const counts: Record<ListedStatus | "all", number> = { all: 0, needs_reply: 0, open: 0, booked: 0, won: 0, lost: 0, blocked: 0 };
    const recent = { added: 0, booked: 0 };
    let total = 0;
    for (const row of grouped.rows) {
      counts[row.status] = row.total;
      counts.all += row.total;
      if (!input.status || input.status === row.status) total += row.matched;
      if (row.status !== "blocked") { recent.added += row.added; recent.booked += row.booked; }
    }
    return { contacts: rows.slice(0, limit).map(toLeadRow), counts, recent, pagination: { limit, offset, total, hasNext: rows.length > limit } };
  });
}

const iso = (value: unknown) => new Date(value as string | Date).toISOString();

function toLeadRow(row: Record<string, unknown>): LeadRow {
  const disposition = (row.disposition as string | null) ?? null;
  return {
    id: row.id as string,
    name: row.name as string | null,
    phone: row.phone as string | null,
    email: row.email as string | null,
    operatorBlockedAt: row.operator_blocked_at ? iso(row.operator_blocked_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lastInteractionAt: iso(row.last_interaction_at),
    status: row.lead_status as LeadStatus,
    sources: row.sources as LeadSource[],
    callCount: row.call_count as number,
    messageCount: row.message_count as number,
    appointmentCount: row.appointment_count as number,
    lastCall: row.last_call_id ? { outcome: resolveCallOutcome({ persisted: row.call_summary as Record<string, unknown> | null, disposition }), disposition } : null,
    lastEmailSubject: row.email_subject ? redactLmcCapabilities(row.email_subject as string) : null,
  };
}

export async function loadLeadStatus(tx: DatabaseTransaction, input: { businessId: string; contactId: string }): Promise<LeadStatus | null> {
  const { rows } = await tx.execute<{ status: LeadStatus }>(sql`${peopleQuery(input.businessId, input.contactId)} select lead_status as status from people`);
  return rows[0]?.status ?? null;
}

/** Records or clears the owner's verdict. It lapses when the person gets in touch again. */
export async function setLeadOutcome(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string; outcome: "won" | "lost" | null },
): Promise<LeadStatus | null> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, { ...input, minimumRole: "scheduler" });
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, input.contactId), eq(contacts.businessId, input.businessId))).limit(1).for("update");
    if (!contact) return null;
    if (input.outcome) {
      const decision = { outcome: input.outcome, decidedByUserId: input.userId, decidedAt: new Date() };
      await tx.insert(leadOutcomes).values({ contactId: input.contactId, businessId: input.businessId, ...decision }).onConflictDoUpdate({ target: leadOutcomes.contactId, set: decision });
    } else {
      await tx.delete(leadOutcomes).where(and(eq(leadOutcomes.contactId, input.contactId), eq(leadOutcomes.businessId, input.businessId)));
    }
    return await loadLeadStatus(tx, input);
  });
}

type Identity = Pick<typeof contacts.$inferSelect, "id" | "name" | "phone" | "email" | "operatorBlockedAt" | "legacyConvexId">;
export type SamePerson = { id: string; name: string | null; phone: string | null; email: string | null; reason: "phone" | "name" };
const phoneDigits = (phone: string) => phone.replace(/\D/g, "").slice(-10);

/** Contacts whose email holds this number. The emails are read once, not once per contact. */
function wroteThisNumber(businessId: string, digits: string): SQL<boolean> {
  if (digits.length !== 10) return sql<boolean>`false`;
  return sql<boolean>`"contacts"."id" in (
    select l.contact_id from lmc_messages m join lmc_leads l on l.id = m.lead_id and l.tenant_id = m.tenant_id
    where m.tenant_id = ${businessId}::uuid and m.direction = 'lead' and l.contact_id is not null
      and m.body ~ ${digits.split("").join("\\D*")})`;
}

/** Contacts whose number is written in this contact's emails. */
async function ownsWrittenNumber(tx: DatabaseTransaction, input: { businessId: string; contactId: string }): Promise<SQL<boolean>> {
  const { rows: [written] } = await tx.execute<{ digits: string | null }>(sql`
    select string_agg(regexp_replace(m.body, '\\D', '', 'g'), ' ') as digits
    from lmc_messages m join lmc_leads l on l.id = m.lead_id and l.tenant_id = m.tenant_id
    where m.tenant_id = ${input.businessId}::uuid and m.direction = 'lead' and l.contact_id = ${input.contactId}::uuid`);
  if (!written?.digits || !/\d{10}/.test(written.digits)) return sql<boolean>`false`;
  const phone = sql`right(regexp_replace("contacts"."phone", '\\D', '', 'g'), 10)`;
  return sql<boolean>`(length(${phone}) = 10 and strpos(${written.digits}::text, ${phone}) > 0)`;
}

/**
 * Finds a caller who also emailed, or the reverse. This is only ever a
 * suggestion: an address said on a call proves nothing, and combining records
 * gives the caller access to the other person's appointments.
 */
export async function findSamePerson(tx: DatabaseTransaction, input: { businessId: string; contact: Identity }): Promise<SamePerson | null> {
  const { contact, businessId } = input;
  if (contact.operatorBlockedAt || Boolean(contact.phone) === Boolean(contact.email)) return null;
  const byPhone = contact.phone ? wroteThisNumber(businessId, phoneDigits(contact.phone)) : await ownsWrittenNumber(tx, { businessId, contactId: contact.id });
  // A first name alone matches too many people.
  const name = contact.name?.trim().replace(/\s+/g, " ") ?? "";
  const byName = name.includes(" ") ? sql<boolean>`lower(regexp_replace(trim("contacts"."name"), '\\s+', ' ', 'g')) = lower(${name})` : sql<boolean>`false`;
  const [match] = await tx.select({ id: contacts.id, name: contacts.name, phone: contacts.phone, email: contacts.email, byPhone })
    .from(contacts)
    .where(and(
      eq(contacts.businessId, businessId), ne(contacts.id, contact.id), isNull(contacts.operatorBlockedAt), isNull(contacts.legacyConvexId),
      ...(contact.phone ? [isNull(contacts.phone), isNotNull(contacts.email)] : [isNotNull(contacts.phone), isNull(contacts.email)]),
      sql`(${byPhone} or ${byName})`,
    ))
    .orderBy(sql`(${byPhone}) is true desc`, contacts.id)
    .limit(1);
  return match ? { id: match.id, name: match.name, phone: match.phone, email: match.email, reason: match.byPhone ? "phone" : "name" } : null;
}

/** Joins a caller's record with the same person's email record. The caller's record stays. */
export async function combineContacts(
  context: DomainContext,
  input: { userId: string; businessId: string; contactId: string; otherContactId: string },
): Promise<string | null> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessAdmin(tx, input);
    const rows = await tx.select().from(contacts)
      .where(and(eq(contacts.businessId, input.businessId), sql`${contacts.id} in (${input.contactId}::uuid, ${input.otherContactId}::uuid)`))
      .orderBy(contacts.id).for("update");
    if (rows.length !== 2) return null;
    const caller = rows.find((row) => row.phone && !row.email);
    const emailer = rows.find((row) => row.email && !row.phone);
    if (!caller || !emailer || emailer.legacyConvexId || caller.operatorBlockedAt || emailer.operatorBlockedAt) {
      throw new LeadError("These two people can't be combined.", 409);
    }
    const now = new Date();
    const moved = { contactId: caller.id };
    for (const table of [conversations, calls, appointments, appointmentChangeVerifications, missedCalls, quotes, invoices, widgetVisitors]) {
      await tx.update(table).set(moved).where(and(eq(table.businessId, input.businessId), eq(table.contactId, emailer.id)));
    }
    await tx.update(lmcLeads).set(moved).where(and(eq(lmcLeads.tenantId, input.businessId), eq(lmcLeads.contactId, emailer.id)));
    // Someone being combined is wanted on the list again.
    await tx.delete(leadOutcomes).where(and(eq(leadOutcomes.businessId, input.businessId), eq(leadOutcomes.outcome, "removed"), sql`${leadOutcomes.contactId} in (${caller.id}::uuid, ${emailer.id}::uuid)`));
    const verdicts = await tx.select().from(leadOutcomes).where(and(eq(leadOutcomes.businessId, input.businessId), sql`${leadOutcomes.contactId} in (${caller.id}::uuid, ${emailer.id}::uuid)`));
    const latest = verdicts.sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime())[0];
    if (latest?.contactId === emailer.id) {
      const verdict = { outcome: latest.outcome, decidedByUserId: latest.decidedByUserId, decidedAt: latest.decidedAt };
      await tx.insert(leadOutcomes).values({ contactId: caller.id, businessId: input.businessId, ...verdict }).onConflictDoUpdate({ target: leadOutcomes.contactId, set: verdict });
    }
    // Both records may carry notes. Deleting the emailer's record would drop theirs.
    const notes = await tx.select().from(contactNotes).where(and(eq(contactNotes.businessId, input.businessId), sql`${contactNotes.contactId} in (${caller.id}::uuid, ${emailer.id}::uuid)`));
    if (notes.some((note) => note.contactId === emailer.id)) {
      const body = [caller.id, emailer.id].flatMap((id) => notes.find((note) => note.contactId === id)?.body ?? []).join("\n\n").slice(0, MAX_CONTACT_NOTES);
      const note = { body, updatedByUserId: input.userId, updatedAt: now };
      await tx.insert(contactNotes).values({ contactId: caller.id, businessId: input.businessId, ...note }).onConflictDoUpdate({ target: contactNotes.contactId, set: note });
    }
    await tx.delete(contacts).where(and(eq(contacts.businessId, input.businessId), eq(contacts.id, emailer.id)));
    await tx.update(contacts).set({
      email: emailer.email, name: caller.name ?? emailer.name, updatedAt: now,
      createdAt: caller.createdAt < emailer.createdAt ? caller.createdAt : emailer.createdAt,
    }).where(and(eq(contacts.businessId, input.businessId), eq(contacts.id, caller.id)));
    await enqueueOutbox(tx, { topic: "realtime.publish", businessId: input.businessId, aggregateType: "contact", aggregateId: caller.id, dedupeKey: `contact:${caller.id}:combined:${emailer.id}`, payload: { type: "conversation.updated", entityId: caller.id } });
    return caller.id;
  });
}
