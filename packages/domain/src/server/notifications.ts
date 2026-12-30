import { formatServiceAddress,OPERATOR_SMS_DISCLOSURE_VERSION } from "@lobbystack/shared";
import { and,eq,gte,inArray,lte,lt,or,sql } from "drizzle-orm";
import { DateTime } from "luxon";
import { isTerminalTwilioMessageStatus,mapTwilioStatusToNotificationStatus,shouldApplyNotificationStatusTransition } from "@lobbystack/shared";

import { appointments,billingAccounts,businesses,calls,contacts,enqueueOutbox,inboxItems,notifications,operatorNotificationDeliveries,operatorNotificationPreferences,phoneNumbers,services,smsConsentEvents,users,withBusinessTransaction,type DatabaseTransaction } from "@lobbystack/db";

import { requireBusinessMembership } from "../authz";
import type { DomainContext } from "./context";
import { enqueueUsageSyncInTransaction } from "./usage";
import { applyNonAiUsageInTransaction } from "./billing";
import { recordUnitEconomicsEventInTransaction } from "./unitEconomics";
import { loadSuspendedOwner, suspendedAlert } from "./tenant-billing";
import { sharedSmsSender } from "./smsSender";

// Caller must hold the appointment row lock, and commit the schedule change in
// this same transaction. A new delivery ID fences even legacy queued jobs.
export async function rescheduleAppointmentReminderInTransaction(
  tx: DatabaseTransaction,
  input: { businessId: string; appointmentId: string; startsAt: Date; revision: number },
): Promise<void> {
  const reminderAt = new Date(input.startsAt.getTime() - 24 * 60 * 60 * 1000);
  // Preserve provider/accounting history and the appointment link while freeing
  // the unique active-reminder slot. Never reuse a sent or processing identity.
  await tx.update(notifications).set({
    kind: `appointment_reminder_superseded:${input.revision}`,
    status: sql`case when ${notifications.status} in ('pending', 'processing') then 'skipped' else ${notifications.status} end`,
    updatedAt: new Date(),
  }).where(and(eq(notifications.businessId, input.businessId), eq(notifications.relatedId, input.appointmentId), eq(notifications.kind, "appointment_reminder")));
  if (reminderAt <= new Date()) return;
  const [reminder] = await tx.insert(notifications).values({ businessId: input.businessId, channel: "sms", kind: "appointment_reminder", relatedId: input.appointmentId, scheduledFor: reminderAt, status: "pending" }).returning({ id: notifications.id });
  if (!reminder) throw new Error("Appointment reminder could not be scheduled.");
  await enqueueOutbox(tx, { topic: "notification.dispatch", businessId: input.businessId, aggregateType: "appointment", aggregateId: input.appointmentId, dedupeKey: `notification:${reminder.id}:dispatch:${input.revision}`, availableAt: reminderAt, payload: { notificationId: reminder.id, appointmentRevision: input.revision } });
}

export type NotificationDelivery = {
  notificationId: string;
  businessId: string;
  channel: "sms" | "email";
  // Notification kind and related (appointment) id are carried through so the
  // worker can attribute a provider delivery failure without re-reading the row.
  kind: string;
  relatedId?: string;
  to: string;
  from?: string;
  subject: string;
  body: string;
};

export type NotificationDeliveryResolution =
  | { kind: "ready"; delivery: NotificationDelivery }
  | { kind: "skipped"; notificationId: string };

// Longer than one send, whose email request gives up after 10 seconds and
// whose text request gives up after 30.
const notificationLeaseMs = 60_000;

export async function claimNotificationDelivery(
  context: DomainContext,
  input: { businessId: string; notificationId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const staleBefore = new Date(Date.now() - notificationLeaseMs);
    const rows = await tx.update(notifications)
      .set({ status: "processing", updatedAt: new Date() })
      .where(and(
        eq(notifications.id, input.notificationId),
        eq(notifications.businessId, input.businessId),
        lte(notifications.scheduledFor, new Date()),
        or(
          eq(notifications.status, "pending"),
          and(eq(notifications.status, "processing"), lt(notifications.updatedAt, staleBefore)),
        ),
      ))
      .returning({ id: notifications.id });
    return rows.length > 0;
  });
}

/** True while the message still has to go out. Only a delivery that ended can be skipped for good. */
export async function isNotificationDeliveryUnsettled(context: DomainContext, input: { businessId: string; notificationId: string }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => (await tx.select({ id: notifications.id }).from(notifications).where(and(eq(notifications.id, input.notificationId), eq(notifications.businessId, input.businessId), inArray(notifications.status, ["pending", "processing"]), lte(notifications.scheduledFor, new Date()))).limit(1)).length > 0);
}

function localeFor(value: string | null | undefined): "en" | "fr" {
  return value?.toLowerCase().startsWith("fr") ? "fr" : "en";
}

function buildAppointmentNotification(input: {
  kind: string;
  locale: "en" | "fr";
  businessName: string;
  serviceName: string;
  startsAt: Date;
  timezone: string;
}): { subject: string; body: string } {
  const date = DateTime.fromJSDate(input.startsAt).setZone(input.timezone).toLocaleString(DateTime.DATETIME_MED);
  if (input.locale === "fr") {
    return {
      subject: input.kind === "appointment_reminder" ? "Rappel de rendez-vous" : "Rendez-vous confirme",
      body: input.kind === "appointment_reminder"
        ? `Rappel de ${input.businessName}: votre rendez-vous ${input.serviceName} est prevu le ${date}.`
        : `${input.businessName}: votre rendez-vous ${input.serviceName} est confirme pour le ${date}.`,
    };
  }
  return {
    subject: input.kind === "appointment_reminder" ? "Appointment reminder" : "Appointment confirmed",
    body: input.kind === "appointment_reminder"
      ? `Reminder from ${input.businessName}: your ${input.serviceName} appointment is scheduled for ${date}.`
      : `${input.businessName}: your ${input.serviceName} appointment is confirmed for ${date}.`,
  };
}

export async function resolveNotificationDelivery(
  context: DomainContext,
  input: { businessId: string; notificationId: string },
): Promise<NotificationDeliveryResolution | null> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const row = (await tx.select({
      notificationId: notifications.id,
      channel: notifications.channel,
      kind: notifications.kind,
      scheduledFor: notifications.scheduledFor,
      relatedId: notifications.relatedId,
      appointmentStatus: appointments.status,
      startsAt: appointments.startsAt,
      timezone: appointments.timezone,
      businessName: businesses.name,
      defaultLocale: businesses.defaultLocale,
      serviceName: services.name,
      contactPhone: contacts.phone,
      contactEmail: contacts.email,
      contactLocale: contacts.preferredLocale,
      smsConsentStatus: contacts.smsConsentStatus,
      operatorBlockedAt: contacts.operatorBlockedAt,
      senderPhone: phoneNumbers.e164,
    })
      .from(notifications)
      .innerJoin(appointments, and(eq(appointments.id, notifications.relatedId), eq(appointments.businessId, notifications.businessId)))
      .innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.businessId, notifications.businessId)))
      .innerJoin(contacts, and(eq(contacts.id, appointments.contactId), eq(contacts.businessId, notifications.businessId)))
      .innerJoin(businesses, eq(businesses.id, notifications.businessId))
      .leftJoin(phoneNumbers, and(eq(phoneNumbers.businessId, notifications.businessId), eq(phoneNumbers.status, "active"), eq(phoneNumbers.smsEnabled, true)))
      .where(and(
        eq(notifications.id, input.notificationId),
        eq(notifications.businessId, input.businessId),
        inArray(notifications.status, ["pending", "processing"]),
        lte(notifications.scheduledFor, new Date()),
      ))
      .limit(1))[0];
    if (!row) {
      return null;
    }
    // A delayed send must not confirm or remind about an appointment that already began.
    if (row.appointmentStatus === "canceled" || row.startsAt <= new Date() || !row.relatedId) {
      return { kind: "skipped", notificationId: row.notificationId };
    }
    if (row.channel !== "sms" && row.channel !== "email") {
      return { kind: "skipped", notificationId: row.notificationId };
    }
    const senderPhone = sharedSmsSender() ?? row.senderPhone;
    if (row.channel === "sms" && (row.smsConsentStatus !== "subscribed" || row.operatorBlockedAt !== null || !senderPhone || !row.contactPhone)) {
      return { kind: "skipped", notificationId: row.notificationId };
    }
    if (row.channel === "email" && !row.contactEmail) {
      return { kind: "skipped", notificationId: row.notificationId };
    }
    const locale = localeFor(row.contactLocale ?? row.defaultLocale);
    const message = buildAppointmentNotification({
      kind: row.kind,
      locale,
      businessName: row.businessName,
      serviceName: row.serviceName,
      startsAt: row.startsAt,
      timezone: row.timezone,
    });
    return {
      kind: "ready",
      delivery: {
        notificationId: row.notificationId,
        businessId: input.businessId,
        channel: row.channel,
        kind: row.kind,
        relatedId: row.relatedId,
        to: row.channel === "sms" ? row.contactPhone! : row.contactEmail!,
        ...(row.channel === "sms" && senderPhone ? { from: senderPhone } : {}),
        subject: message.subject,
        // The public text messages page quotes these; keep both the same.
        body: row.channel === "sms" ? `${message.body} ${locale === "fr" ? "Repondez STOP pour ne plus recevoir de textos." : "Reply STOP to opt out."}` : message.body,
      },
    };
  });
}

export async function markNotificationSent(
  context: DomainContext,
  input: { businessId: string; notificationId: string; providerMessageId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(notifications)
      .set({ status: "sent", providerMessageId: input.providerMessageId, updatedAt: new Date() })
      .where(and(eq(notifications.id, input.notificationId), eq(notifications.businessId, input.businessId), eq(notifications.status, "processing")))
      .returning({ id: notifications.id });
    return rows.length > 0;
  });
}

export async function updateNotificationDeliveryStatus(context: DomainContext, input: { businessId: string; notificationId: string; providerMessageId: string; providerStatus: string; providerPrice?: number; providerPriceUnit?: string; providerCostUsd?: number; providerNumSegments?: number }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const current = (await tx.select({ status: notifications.status, providerMessageId: notifications.providerMessageId, channel: notifications.channel, createdAt: notifications.createdAt }).from(notifications).where(and(eq(notifications.id, input.notificationId), eq(notifications.businessId, input.businessId))).limit(1))[0];
    if (!current) return false;
    const nextStatus = mapTwilioStatusToNotificationStatus(input.providerStatus);
    const applyStatus = shouldApplyNotificationStatusTransition(current.status, nextStatus);
    const hasProviderPricing = input.providerPrice !== undefined || input.providerPriceUnit !== undefined || input.providerCostUsd !== undefined || input.providerNumSegments !== undefined;
    if (!applyStatus && !hasProviderPricing) return false;
    await tx.update(notifications).set({ ...(current.providerMessageId ? {} : { providerMessageId: input.providerMessageId }), ...(input.providerPrice !== undefined ? { providerPrice: input.providerPrice } : {}), ...(input.providerPriceUnit !== undefined ? { providerPriceUnit: input.providerPriceUnit } : {}), ...(input.providerCostUsd !== undefined ? { providerCostUsd: input.providerCostUsd } : {}), ...(input.providerNumSegments !== undefined ? { providerNumSegments: input.providerNumSegments } : {}), ...(applyStatus ? { status: nextStatus } : {}), updatedAt: new Date() }).where(and(eq(notifications.id, input.notificationId), eq(notifications.businessId, input.businessId)));
    if (current.channel === "sms" && input.providerNumSegments !== undefined) {
      const usageEventId = await applyNonAiUsageInTransaction(tx, { operation: "correct", businessId: input.businessId, sourceKey: `alert_sms:notification:${input.notificationId}`, usageKind: "alert_sms_segments", quantity: input.providerNumSegments, recordedAt: new Date() });
      await enqueueUsageSyncInTransaction(tx, { businessId: input.businessId, usageEventId });
    }
    if (current.channel === "sms" && isTerminalTwilioMessageStatus(input.providerStatus) && (input.providerCostUsd === undefined || input.providerNumSegments === undefined)) await enqueueOutbox(tx, { topic: "sms.syncPrice", businessId: input.businessId, aggregateType: "notification", aggregateId: input.notificationId, dedupeKey: `notification:${input.notificationId}:price:${input.providerStatus.trim().toLowerCase()}`, payload: { notificationId: input.notificationId, providerMessageId: input.providerMessageId, providerStatus: input.providerStatus } });
    if (input.providerCostUsd !== undefined) await recordUnitEconomicsEventInTransaction(tx, { businessId: input.businessId, eventKey: `notification_provider:${input.notificationId}`, eventKind: "notification_provider", channel: current.channel, costUsd: input.providerCostUsd, occurredAt: current.createdAt, ...(input.providerNumSegments !== undefined ? { quantity: input.providerNumSegments, quantityUnit: "segment" } : {}), provider: "twilio", notificationId: input.notificationId });
    return true;
  });
}

export async function markNotificationSkipped(
  context: DomainContext,
  input: { businessId: string; notificationId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(notifications)
      .set({ status: "skipped", updatedAt: new Date() })
      .where(and(eq(notifications.id, input.notificationId), eq(notifications.businessId, input.businessId), eq(notifications.status, "processing")))
      .returning({ id: notifications.id });
    return rows.length > 0;
  });
}

export async function releaseNotificationDelivery(
  context: DomainContext,
  input: { businessId: string; notificationId: string },
): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const rows = await tx.update(notifications)
      .set({ status: "pending", updatedAt: new Date() })
      .where(and(
        eq(notifications.id, input.notificationId),
        eq(notifications.businessId, input.businessId),
        eq(notifications.status, "processing"),
      ))
      .returning({ id: notifications.id });
    return rows.length > 0;
  });
}

export async function setNotificationPreferences(
  context: DomainContext,
  input: { userId: string; businessId: string; emailEnabled: boolean; smsEnabled: boolean; eventPreferences: OperatorNotificationEventPreferences; dailySummaryEnabled?: boolean; dailySummarySendTime?: string | null; smsConsent?: boolean },
): Promise<void> {
  assertDailySummaryTime(input.dailySummarySendTime);
  if (input.dailySummaryEnabled && !input.dailySummarySendTime) {
    throw new Error("A daily summary send time is required when daily summaries are enabled.");
  }
  await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    const currentUser = (await tx.select({ phone: users.phone }).from(users).where(eq(users.id, input.userId)).limit(1))[0];
    const previous = (await tx.select({ smsConsentGrantedAt: operatorNotificationPreferences.smsConsentGrantedAt, smsConsentRevokedAt: operatorNotificationPreferences.smsConsentRevokedAt, smsConsentDisclosureVersion: operatorNotificationPreferences.smsConsentDisclosureVersion }).from(operatorNotificationPreferences).where(and(eq(operatorNotificationPreferences.businessId, input.businessId), eq(operatorNotificationPreferences.userId, input.userId))).limit(1))[0];
    const existingConsent = Boolean(previous?.smsConsentGrantedAt && previous.smsConsentDisclosureVersion === OPERATOR_SMS_DISCLOSURE_VERSION && (!previous.smsConsentRevokedAt || previous.smsConsentGrantedAt > previous.smsConsentRevokedAt));
    if ((input.smsEnabled || Object.values(input.eventPreferences).some(event => event.sms)) && input.smsConsent !== false && input.smsConsent !== true && !existingConsent) throw new Error("SMS notification consent is required before enabling SMS alerts.");
    const consentChanged = input.smsConsent !== undefined && Boolean(input.smsConsent) !== existingConsent;
    const consentNow = input.smsConsent === true ? new Date() : input.smsConsent === false ? new Date() : undefined;
    await tx.insert(operatorNotificationPreferences).values({
      businessId: input.businessId,
      userId: input.userId,
      emailEnabled: input.emailEnabled,
      smsEnabled: input.smsEnabled,
      eventPreferences: input.eventPreferences,
      dailySummaryEnabled: input.dailySummaryEnabled ?? false,
      dailySummarySendTime: input.dailySummarySendTime ?? null,
      ...(input.smsConsent === true ? { smsConsentGrantedAt: consentNow, smsConsentDisclosureVersion: OPERATOR_SMS_DISCLOSURE_VERSION } : {}),
      ...(input.smsConsent === false ? { smsConsentRevokedAt: consentNow } : {}),
      ...(input.smsConsent !== undefined ? { smsConsentSource: "operator_settings" } : {}),
    }).onConflictDoUpdate({
      target: [operatorNotificationPreferences.businessId, operatorNotificationPreferences.userId],
      set: { emailEnabled: input.emailEnabled, smsEnabled: input.smsEnabled, eventPreferences: input.eventPreferences, dailySummaryEnabled: input.dailySummaryEnabled ?? false, dailySummarySendTime: input.dailySummarySendTime ?? null, ...(input.smsConsent === true ? { smsConsentGrantedAt: consentNow, smsConsentRevokedAt: null, smsConsentDisclosureVersion: OPERATOR_SMS_DISCLOSURE_VERSION } : {}), ...(input.smsConsent === false ? { smsConsentRevokedAt: consentNow } : {}), ...(input.smsConsent !== undefined ? { smsConsentSource: "operator_settings" } : {}), updatedAt: new Date() },
    });
    if (consentChanged && consentNow && currentUser?.phone) await tx.insert(smsConsentEvents).values({ businessId: input.businessId, phone: currentUser.phone, recipientType: "operator", action: input.smsConsent ? "operator_alert_consent_granted" : "operator_alert_consent_revoked", source: "operator_settings" });
  });
}

export const operatorNotificationEventKeys = ["voiceMessage", "pausedSms", "smsFailed", "calendarSync", "transferFailed", "aiReplyFailed", "widgetChat", "webhookDisabled", "missedCall", "emergency", "ownerBrief", "appointment"] as const;
export type OperatorNotificationEventKey = (typeof operatorNotificationEventKeys)[number];
export type OperatorNotificationEventPreferences = Record<OperatorNotificationEventKey, { email: boolean; sms: boolean }>;

export function defaultOperatorNotificationEventPreferences(): OperatorNotificationEventPreferences {
  const defaults = Object.fromEntries(operatorNotificationEventKeys.map((key) => [key, { email: true, sms: false }])) as OperatorNotificationEventPreferences;
  // An emergency should reach a phone, not only an inbox. Still needs the operator's SMS consent.
  defaults.emergency = { email: true, sms: true };
  return defaults;
}

const dailySummaryTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const dailySummaryLabels: Record<OperatorNotificationEventKey, string> = {
  voiceMessage: "Voice messages",
  pausedSms: "Paused SMS",
  smsFailed: "Failed SMS",
  calendarSync: "Calendar sync issues",
  transferFailed: "Transfer failures",
  aiReplyFailed: "AI reply failures",
  widgetChat: "Website chat messages",
  webhookDisabled: "Webhook endpoints turned off",
  missedCall: "Missed calls",
  emergency: "Emergencies",
  ownerBrief: "Daily owner brief",
  appointment: "Appointments",
};

function assertDailySummaryTime(value: string | null | undefined): void {
  if (value !== null && value !== undefined && !dailySummaryTimePattern.test(value)) {
    throw new Error("Daily summary time must use 24-hour HH:mm format.");
  }
}

function alertCounts(counts: Record<OperatorNotificationEventKey, number>): string {
  return operatorNotificationEventKeys.filter((key) => counts[key] > 0).map((key) => `${dailySummaryLabels[key]}: ${counts[key]}`).join("; ");
}

function buildDailySummary(input: { businessName: string; date: string; counts: Record<OperatorNotificationEventKey, number>; total: number }): { subject: string; body: string } {
  return {
    subject: `${input.businessName} daily operator summary`,
    body: `${input.businessName} operational summary for ${input.date}: ${input.total} alert${input.total === 1 ? "" : "s"}. ${alertCounts(input.counts)}`,
  };
}

export function dashboardLink(path: string): string | undefined {
  const base = process.env.APP_BASE_URL?.trim().replace(/\/+$/, "");
  return base ? `${base}${path}` : undefined;
}

/** The most visits one email lists; a longer day is on the dashboard. */
const MAX_SUMMARY_VISITS = 25;

/** What the owner needs in the morning: how yesterday went, who is waiting and where to be today. */
async function loadDailySummary(tx: DatabaseTransaction, input: { businessId: string; previousDayStart: Date; currentDayStart: Date; nextDayStart: Date }) {
  const { businessId, previousDayStart, currentDayStart, nextDayStart } = input;
  const count = sql<number>`count(*)::int`;
  const [[yesterdayCalls], [yesterdayBookings], [waiting], visits] = [
    await tx.select({ count }).from(calls).where(and(eq(calls.businessId, businessId), gte(calls.startedAt, previousDayStart), lt(calls.startedAt, currentDayStart), sql`coalesce(${calls.sessionPurpose}, '') not in ('prospect_demo', 'evaluation')`)),
    await tx.select({ count }).from(appointments).where(and(eq(appointments.businessId, businessId), gte(appointments.createdAt, previousDayStart), lt(appointments.createdAt, currentDayStart))),
    await tx.select({ count }).from(inboxItems).where(and(eq(inboxItems.businessId, businessId), eq(inboxItems.kind, "voice_message"), eq(inboxItems.status, "open"))),
    await tx.select({ startsAt: appointments.startsAt, timezone: appointments.timezone, serviceName: services.name, contactName: contacts.name, contactPhone: contacts.phone, serviceLocation: appointments.serviceLocation })
      .from(appointments)
      .innerJoin(services, and(eq(services.id, appointments.serviceId), eq(services.businessId, businessId)))
      .innerJoin(contacts, and(eq(contacts.id, appointments.contactId), eq(contacts.businessId, businessId)))
      .where(and(eq(appointments.businessId, businessId), gte(appointments.startsAt, currentDayStart), lt(appointments.startsAt, nextDayStart), sql`${appointments.status} not like 'cancel%'`))
      .orderBy(appointments.startsAt).limit(MAX_SUMMARY_VISITS),
  ];
  return { calls: yesterdayCalls?.count ?? 0, booked: yesterdayBookings?.count ?? 0, waiting: waiting?.count ?? 0, visits };
}

function dailySummaryEmail(summary: Awaited<ReturnType<typeof loadDailySummary>>, input: { businessName: string; day: DateTime; alerts: string }): { subject: string; body: string } {
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const link = dashboardLink("/");
  return {
    subject: `${input.businessName}: ${summary.visits.length ? `${plural(summary.visits.length, "appointment", "appointments")} today` : "your daily summary"}, ${input.day.toFormat("ccc, LLL d")}`.slice(0, 200),
    body: [
      `Yesterday: ${plural(summary.calls, "call", "calls")}, ${plural(summary.booked, "new appointment", "new appointments")}`,
      summary.waiting ? `Waiting for a call back: ${summary.waiting}` : "",
      input.alerts ? `Alerts yesterday: ${input.alerts}` : "",
      summary.visits.length ? "Today's appointments:" : "Today's appointments: none",
      ...summary.visits.map((visit) => `${DateTime.fromJSDate(visit.startsAt).setZone(visit.timezone).toFormat("h:mm a")}: ${[visit.serviceName, visit.contactName ?? visit.contactPhone, formatServiceAddress(visit.serviceLocation)].filter(Boolean).join(", ")}`),
      link ? `Dashboard: ${link}` : "",
    ].filter(Boolean).join("\n"),
  };
}

async function resolveOperatorSmsSender(tx: DatabaseTransaction, businessId: string): Promise<string | null> {
  const shared = sharedSmsSender();
  if (shared) return shared;
  const account = (await tx.select({ plan: billingAccounts.plan }).from(billingAccounts).where(eq(billingAccounts.businessId, businessId)).limit(1))[0];
  const business = (await tx.select({ deploymentMode: businesses.deploymentMode }).from(businesses).where(eq(businesses.id, businessId)).limit(1))[0];
  const selfHosted = account?.plan ? account.plan === "self_hosted_standard" : business?.deploymentMode !== "cloud";
  if (!selfHosted) return process.env.TWILIO_ALERT_SMS_FROM?.trim() || null;
  return (await tx.select({ e164: phoneNumbers.e164 }).from(phoneNumbers).where(and(eq(phoneNumbers.businessId, businessId), eq(phoneNumbers.status, "active"), eq(phoneNumbers.smsEnabled, true))).limit(1))[0]?.e164 ?? null;
}

export async function getNotificationPreferences(context: DomainContext, input: { userId: string; businessId: string; phoneVerified?: boolean }): Promise<{ emailEnabled: boolean; smsEnabled: boolean; smsConsent: boolean; eventPreferences: OperatorNotificationEventPreferences; dailySummaryEnabled: boolean; dailySummarySendTime: string | null; canUseSms: boolean; smsUnavailableReason: "phone_unverified" | "sender_missing" | null }> {
  return await withBusinessTransaction(context.db, { ...input, actorType: "operator" }, async (tx) => {
    await requireBusinessMembership(tx, input);
    const row = (await tx.select().from(operatorNotificationPreferences).where(and(eq(operatorNotificationPreferences.businessId, input.businessId), eq(operatorNotificationPreferences.userId, input.userId))).limit(1))[0];
    const sender = await resolveOperatorSmsSender(tx, input.businessId);
    const phoneVerified = input.phoneVerified === true;
    const canUseSms = phoneVerified && Boolean(sender);
    const channelState = { canUseSms, smsUnavailableReason: phoneVerified ? sender ? null : "sender_missing" as const : "phone_unverified" as const };
    const smsConsent = Boolean(row?.smsConsentGrantedAt && row.smsConsentDisclosureVersion === OPERATOR_SMS_DISCLOSURE_VERSION && (!row.smsConsentRevokedAt || row.smsConsentGrantedAt > row.smsConsentRevokedAt));
    const canSendSms = canUseSms && smsConsent;
    const storedEvents = { ...defaultOperatorNotificationEventPreferences(), ...row?.eventPreferences } as OperatorNotificationEventPreferences;
    const eventPreferences = canSendSms ? storedEvents : Object.fromEntries(Object.entries(storedEvents).map(([key, value]) => [key, { ...value, sms: false }])) as OperatorNotificationEventPreferences;
    return { emailEnabled: row?.emailEnabled ?? true, smsEnabled: canSendSms && Boolean(row?.smsEnabled), smsConsent, eventPreferences, dailySummaryEnabled: row?.dailySummaryEnabled ?? false, dailySummarySendTime: row?.dailySummarySendTime ?? null, ...channelState };
  });
}

export async function queueDailyOperatorSummaries(context: DomainContext, input: { businessId: string; now?: Date }): Promise<{ eligible: number; queued: number }> {
  const now = input.now ?? new Date();
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const business = (await tx.select({ name: businesses.name, timezone: businesses.timezone }).from(businesses).where(eq(businesses.id, input.businessId)).limit(1))[0];
    if (!business) return { eligible: 0, queued: 0 };
    const local = DateTime.fromJSDate(now).setZone(business.timezone);
    if (!local.isValid) throw new Error("Business timezone is invalid.");
    const localDate = local.toISODate();
    if (!localDate) return { eligible: 0, queued: 0 };
    const currentDayStart = local.startOf("day");
    const previousDayStart = currentDayStart.minus({ days: 1 });
    const sendTime = local.toFormat("HH:mm");
    const recipientResult = await tx.execute(sql`SELECT user_id AS "userId", email, phone, email_enabled AS "emailEnabled", sms_enabled AS "smsEnabled", daily_summary_enabled AS "dailySummaryEnabled", daily_summary_send_time AS "dailySummarySendTime", sms_consent_granted_at AS "smsConsentGrantedAt", sms_consent_revoked_at AS "smsConsentRevokedAt", sms_consent_disclosure_version AS "smsConsentDisclosureVersion" FROM app.resolve_operator_notification_recipients(${input.businessId}::uuid)`);
    type SummaryRecipient = { userId: string; email: string; phone: string | null; emailEnabled: boolean; smsEnabled: boolean; dailySummaryEnabled: boolean; dailySummarySendTime: string | null; smsConsentGrantedAt: Date | null; smsConsentRevokedAt: Date | null; smsConsentDisclosureVersion: string | null };
    const preferences = (recipientResult.rows as SummaryRecipient[]).filter((preference) => preference.dailySummaryEnabled && preference.dailySummarySendTime === sendTime);
    if (preferences.length === 0) return { eligible: 0, queued: 0 };
    const sender = await resolveOperatorSmsSender(tx, input.businessId);
    const summary = await loadDailySummary(tx, { businessId: input.businessId, previousDayStart: previousDayStart.toJSDate(), currentDayStart: currentDayStart.toJSDate(), nextDayStart: currentDayStart.plus({ days: 1 }).toJSDate() });
    const nothingHappened = !summary.calls && !summary.booked && !summary.waiting && !summary.visits.length;
    let queued = 0;
    for (const preference of preferences) {
      const alerts = await tx.select({ eventKind: operatorNotificationDeliveries.eventKind, eventKey: operatorNotificationDeliveries.eventKey })
        .from(operatorNotificationDeliveries)
        .where(and(
          eq(operatorNotificationDeliveries.businessId, input.businessId),
          eq(operatorNotificationDeliveries.userId, preference.userId),
          inArray(operatorNotificationDeliveries.eventKind, operatorNotificationEventKeys),
          gte(operatorNotificationDeliveries.createdAt, previousDayStart.toJSDate()),
          lt(operatorNotificationDeliveries.createdAt, currentDayStart.toJSDate()),
        ));
      const uniqueAlerts = new Map<string, OperatorNotificationEventKey>();
      for (const alert of alerts) {
        if (operatorNotificationEventKeys.includes(alert.eventKind as OperatorNotificationEventKey)) uniqueAlerts.set(alert.eventKey, alert.eventKind as OperatorNotificationEventKey);
      }
      if (uniqueAlerts.size === 0 && nothingHappened) continue;
      const counts = Object.fromEntries(operatorNotificationEventKeys.map((key) => [key, 0])) as Record<OperatorNotificationEventKey, number>;
      for (const eventKind of uniqueAlerts.values()) counts[eventKind] += 1;
      const texted = buildDailySummary({ businessName: business.name, date: previousDayStart.toISODate() ?? "previous day", counts, total: uniqueAlerts.size });
      const eventKey = `dailyDigest:${input.businessId}:${localDate}:${preference.userId}`;
      const smsConsent = Boolean(preference.smsConsentGrantedAt && preference.smsConsentDisclosureVersion === OPERATOR_SMS_DISCLOSURE_VERSION && (!preference.smsConsentRevokedAt || preference.smsConsentGrantedAt > preference.smsConsentRevokedAt));
      const channels = [
        preference.emailEnabled ? { channel: "email", destination: preference.email, ...dailySummaryEmail(summary, { businessName: business.name, day: local, alerts: alertCounts(counts) }) } : null,
        // A text stays one line, and only goes out when there was something to alert about.
        uniqueAlerts.size && preference.smsEnabled && smsConsent && preference.phone && sender ? { channel: "sms", destination: preference.phone, sender, ...texted } : null,
      ].filter((channel): channel is { channel: string; destination: string; subject: string; body: string; sender?: string } => Boolean(channel));
      for (const channel of channels) {
        const [delivery] = await tx.insert(operatorNotificationDeliveries).values({
          businessId: input.businessId,
          userId: preference.userId,
          eventKind: "dailyDigest",
          eventKey,
          channel: channel.channel,
          destination: channel.destination,
          ...(channel.sender ? { sender: channel.sender } : {}),
          subject: channel.subject,
          body: channel.body,
          scheduledFor: now,
          contentExpiresAt: new Date(now.getTime() + 30 * 86_400_000),
        }).onConflictDoNothing().returning({ id: operatorNotificationDeliveries.id });
        if (!delivery) continue;
        queued += 1;
        await enqueueOutbox(tx, { topic: "notification.dispatch", businessId: input.businessId, aggregateType: "operator_notification_delivery", aggregateId: delivery.id, dedupeKey: `operator-notification:${delivery.id}:dispatch`, payload: { operatorDeliveryId: delivery.id } });
      }
    }
    return { eligible: preferences.length, queued };
  });
}

export async function queueOperatorAlert(context: DomainContext, input: { businessId: string; eventKind: OperatorNotificationEventKey; eventKey: string; subject: string; body: string }): Promise<string[]> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => await queueOperatorAlertInTransaction(tx, input));
}

export async function queueOperatorAlertInTransaction(tx: DatabaseTransaction, input: { businessId: string; eventKind: OperatorNotificationEventKey; eventKey: string; subject: string; body: string }): Promise<string[]> {
  type Recipient = { userId: string; email: string; phone: string | null; preferences: OperatorNotificationEventPreferences | null; emailEnabled: boolean; smsEnabled: boolean; smsConsentGrantedAt: Date | null; smsConsentRevokedAt: Date | null; smsConsentDisclosureVersion: string | null };
  const result = await tx.execute(sql`SELECT user_id AS "userId", email, phone, event_preferences AS preferences, email_enabled AS "emailEnabled", sms_enabled AS "smsEnabled", sms_consent_granted_at AS "smsConsentGrantedAt", sms_consent_revoked_at AS "smsConsentRevokedAt", sms_consent_disclosure_version AS "smsConsentDisclosureVersion" FROM app.resolve_operator_notification_recipients(${input.businessId}::uuid)`);
  const recipients = result.rows as Recipient[];
  const sender = await resolveOperatorSmsSender(tx, input.businessId);
  const deliveryIds: string[] = [];
  // While the account is suspended nobody answers the lead for them, so every alert goes out by email, whatever they chose.
  const suspended = await loadSuspendedOwner(tx, input.businessId);
  const { subject, body } = suspended ? suspendedAlert(input) : input;
  if (suspended && !recipients.some((recipient) => recipient.email.toLowerCase() === suspended.email.toLowerCase())) {
    // The person who pays may not have a login yet.
    await enqueueOutbox(tx, { topic: "email.send", businessId: input.businessId, aggregateType: "tenant_billing", aggregateId: input.businessId, dedupeKey: `suspended-alert:${input.businessId}:${input.eventKey}`, payload: { template: "operator_alert", to: suspended.email, subject, variables: { message: body } } });
  }
  for (const recipient of recipients) {
    const event = { ...defaultOperatorNotificationEventPreferences()[input.eventKind], ...(recipient.preferences?.[input.eventKind] ?? {}) };
      const smsConsent = Boolean(recipient.smsConsentGrantedAt && recipient.smsConsentDisclosureVersion === OPERATOR_SMS_DISCLOSURE_VERSION && (!recipient.smsConsentRevokedAt || recipient.smsConsentGrantedAt > recipient.smsConsentRevokedAt));
      const channels = [suspended || (recipient.emailEnabled !== false && event.email) ? { channel: "email", destination: recipient.email } : null, recipient.smsEnabled === true && smsConsent && event.sms && recipient.phone && sender ? { channel: "sms", destination: recipient.phone, sender } : null].filter((value): value is { channel: string; destination: string; sender?: string } => Boolean(value));
    for (const channel of channels) {
      const [delivery] = await tx.insert(operatorNotificationDeliveries).values({ businessId: input.businessId, userId: recipient.userId, eventKind: input.eventKind, eventKey: input.eventKey, channel: channel.channel, destination: channel.destination, ...(channel.sender ? { sender: channel.sender } : {}), subject, body, contentExpiresAt: new Date(Date.now() + 30 * 86_400_000) }).onConflictDoNothing().returning({ id: operatorNotificationDeliveries.id });
      if (!delivery) continue;
      deliveryIds.push(delivery.id);
      await enqueueOutbox(tx, { topic: "notification.dispatch", businessId: input.businessId, aggregateType: "operator_notification_delivery", aggregateId: delivery.id, dedupeKey: `operator-notification:${delivery.id}:dispatch`, payload: { operatorDeliveryId: delivery.id } });
    }
  }
  return deliveryIds;
}

export async function claimOperatorNotificationDelivery(context: DomainContext, input: { businessId: string; deliveryId: string }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => (await tx.update(operatorNotificationDeliveries).set({ status: "processing", updatedAt: new Date() }).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId), or(eq(operatorNotificationDeliveries.status, "pending"), and(eq(operatorNotificationDeliveries.status, "processing"), lt(operatorNotificationDeliveries.updatedAt, new Date(Date.now() - notificationLeaseMs)))))).returning({ id: operatorNotificationDeliveries.id })).length > 0);
}

/** True while the alert still has to go out. Only a delivery that ended can be skipped for good. */
export async function isOperatorNotificationDeliveryUnsettled(context: DomainContext, input: { businessId: string; deliveryId: string }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => (await tx.select({ id: operatorNotificationDeliveries.id }).from(operatorNotificationDeliveries).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId), inArray(operatorNotificationDeliveries.status, ["pending", "processing"]))).limit(1)).length > 0);
}

export async function loadOperatorNotificationDelivery(context: DomainContext, input: { businessId: string; deliveryId: string }) {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const delivery = (await tx.select({ id: operatorNotificationDeliveries.id, businessId: operatorNotificationDeliveries.businessId, userId: operatorNotificationDeliveries.userId, eventKind: operatorNotificationDeliveries.eventKind, eventKey: operatorNotificationDeliveries.eventKey, channel: operatorNotificationDeliveries.channel, status: operatorNotificationDeliveries.status, destination: operatorNotificationDeliveries.destination, sender: operatorNotificationDeliveries.sender, subject: operatorNotificationDeliveries.subject, body: operatorNotificationDeliveries.body, providerMessageId: operatorNotificationDeliveries.providerMessageId, scheduledFor: operatorNotificationDeliveries.scheduledFor, sentAt: operatorNotificationDeliveries.sentAt, contentExpiresAt: operatorNotificationDeliveries.contentExpiresAt, lastError: operatorNotificationDeliveries.lastError, createdAt: operatorNotificationDeliveries.createdAt, updatedAt: operatorNotificationDeliveries.updatedAt })
      .from(operatorNotificationDeliveries).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId), eq(operatorNotificationDeliveries.status, "processing"))).limit(1))[0];
    if (!delivery) return null;
    if (delivery.channel === "sms") {
      type Recipient = { userId: string; phone: string | null; smsEnabled: boolean; smsConsentGrantedAt: Date | null; smsConsentRevokedAt: Date | null; smsConsentDisclosureVersion: string | null };
      const result = await tx.execute(sql`SELECT user_id AS "userId", phone, sms_enabled AS "smsEnabled", sms_consent_granted_at AS "smsConsentGrantedAt", sms_consent_revoked_at AS "smsConsentRevokedAt", sms_consent_disclosure_version AS "smsConsentDisclosureVersion" FROM app.resolve_operator_notification_recipients(${input.businessId}::uuid)`);
      const recipient = (result.rows as Recipient[]).find((row) => row.userId === delivery.userId);
      const consent = Boolean(recipient?.smsConsentGrantedAt && recipient.smsConsentDisclosureVersion === OPERATOR_SMS_DISCLOSURE_VERSION && (!recipient.smsConsentRevokedAt || recipient.smsConsentGrantedAt > recipient.smsConsentRevokedAt));
      if (!recipient?.smsEnabled || !consent || !recipient.phone || recipient.phone !== delivery.destination || !delivery.sender) return null;
    }
    return delivery;
  });
}

export async function markOperatorNotificationSent(context: DomainContext, input: { businessId: string; deliveryId: string; providerMessageId: string }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => { await tx.update(operatorNotificationDeliveries).set({ status: "sent", providerMessageId: input.providerMessageId, sentAt: new Date(), updatedAt: new Date() }).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId), eq(operatorNotificationDeliveries.status, "processing"))); });
}

export async function markOperatorNotificationSkipped(context: DomainContext, input: { businessId: string; deliveryId: string; error?: string }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => { await tx.update(operatorNotificationDeliveries).set({ status: "skipped", lastError: input.error ?? null, updatedAt: new Date() }).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId), eq(operatorNotificationDeliveries.status, "processing"))); });
}

export async function updateOperatorNotificationDeliveryStatus(context: DomainContext, input: { businessId: string; deliveryId: string; providerMessageId: string; providerStatus: string; providerPrice?: number; providerPriceUnit?: string; providerCostUsd?: number; providerNumSegments?: number }): Promise<boolean> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const current = (await tx.select({ status: operatorNotificationDeliveries.status, providerMessageId: operatorNotificationDeliveries.providerMessageId, channel: operatorNotificationDeliveries.channel, createdAt: operatorNotificationDeliveries.createdAt }).from(operatorNotificationDeliveries).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId))).limit(1))[0];
    if (!current) return false;
    const nextStatus = mapTwilioStatusToNotificationStatus(input.providerStatus);
    const applyStatus = shouldApplyNotificationStatusTransition(current.status, nextStatus);
    const hasProviderPricing = input.providerPrice !== undefined || input.providerPriceUnit !== undefined || input.providerCostUsd !== undefined || input.providerNumSegments !== undefined;
    if (!applyStatus && !hasProviderPricing) return false;
    await tx.update(operatorNotificationDeliveries).set({ ...(current.providerMessageId ? {} : { providerMessageId: input.providerMessageId }), ...(input.providerPrice !== undefined ? { providerPrice: input.providerPrice } : {}), ...(input.providerPriceUnit !== undefined ? { providerPriceUnit: input.providerPriceUnit } : {}), ...(input.providerCostUsd !== undefined ? { providerCostUsd: input.providerCostUsd } : {}), ...(input.providerNumSegments !== undefined ? { providerNumSegments: input.providerNumSegments } : {}), ...(applyStatus ? { status: nextStatus, ...(nextStatus === "delivered" ? { sentAt: new Date() } : {}), lastError: nextStatus === "failed" ? "Twilio delivery failed." : null } : {}), updatedAt: new Date() }).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId)));
    if (current.channel === "sms" && input.providerNumSegments !== undefined) {
      const usageEventId = await applyNonAiUsageInTransaction(tx, { operation: "correct", businessId: input.businessId, sourceKey: `alert_sms:operator_notification:${input.deliveryId}`, usageKind: "alert_sms_segments", quantity: input.providerNumSegments, recordedAt: new Date() });
      await enqueueUsageSyncInTransaction(tx, { businessId: input.businessId, usageEventId });
    }
    if (current.channel === "sms" && isTerminalTwilioMessageStatus(input.providerStatus) && (input.providerCostUsd === undefined || input.providerNumSegments === undefined)) await enqueueOutbox(tx, { topic: "sms.syncPrice", businessId: input.businessId, aggregateType: "operator_notification_delivery", aggregateId: input.deliveryId, dedupeKey: `operator-notification:${input.deliveryId}:price:${input.providerStatus.trim().toLowerCase()}`, payload: { operatorDeliveryId: input.deliveryId, providerMessageId: input.providerMessageId, providerStatus: input.providerStatus } });
    if (input.providerCostUsd !== undefined) await recordUnitEconomicsEventInTransaction(tx, { businessId: input.businessId, eventKey: `operator_notification_provider:${input.deliveryId}`, eventKind: "operator_notification_provider", channel: current.channel, costUsd: input.providerCostUsd, occurredAt: current.createdAt, ...(input.providerNumSegments !== undefined ? { quantity: input.providerNumSegments, quantityUnit: "segment" } : {}), provider: "twilio", operatorNotificationDeliveryId: input.deliveryId });
    return true;
  });
}

export async function releaseOperatorNotificationDelivery(context: DomainContext, input: { businessId: string; deliveryId: string; error?: string }): Promise<void> {
  await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => { await tx.update(operatorNotificationDeliveries).set({ status: "pending", lastError: input.error ?? null, updatedAt: new Date() }).where(and(eq(operatorNotificationDeliveries.id, input.deliveryId), eq(operatorNotificationDeliveries.businessId, input.businessId), eq(operatorNotificationDeliveries.status, "processing"))); });
}
