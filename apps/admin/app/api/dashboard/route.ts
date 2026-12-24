import { and, count, desc, eq, gte, ne, notInArray } from "drizzle-orm";
import { NextResponse } from "next/server";

import {
  dashboardAggregatesQuery,
  type DashboardAggregates,
  appointments,
  businesses,
  calls,
  contacts,
  conversations,
  conversationSessions,
  phoneNumbers,
  services,
  staff,
  tenantCapabilityOverrides,
} from "@lobbystack/db";
import { hasOpenVoiceLimitRequest, isVoiceLimitReachedInTransaction, listOpenVoiceFollowUps, resolveCallOutcome } from "@lobbystack/domain";
import { isLmcEmailLeadsEnabled, isPilotMode } from "@lobbystack/shared";
import { asApiResponse, getDispatcherDatabase, withOperatorTransaction } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1_000;

/** Percent change between two reporting periods, matching the previous dashboard math. */
function percentageDelta(current: number, previous: number): number {
  if (previous === 0) return current === 0 ? 0 : 100;
  return ((current - previous) / previous) * 100;
}

/** Duration used by the recent-call list; mirrors the SQL duration expression below. */
function durationSeconds(call: { providerDurationSeconds: number | null; startedAt: Date; endedAt: Date | null }): number {
  if (call.providerDurationSeconds !== null) return call.providerDurationSeconds;
  if (!call.endedAt) return 0;
  return Math.max(0, Math.round((call.endedAt.getTime() - call.startedAt.getTime()) / 1_000));
}

/** First day of the month in UTC, formatted like the SQL month buckets. */
function utcMonthKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}


export async function GET(request: Request) {
  try {
    return NextResponse.json(await withOperatorTransaction(request, async ({ businessId, tx }) => {
      const now = new Date();
      const range = new URL(request.url).searchParams.get("days");
      const days = range === "7" ? 7 : range === "90" ? 90 : 30;
      const currentStart = new Date(now.getTime() - days * DAY_MS);
      const previousStart = new Date(now.getTime() - 2 * days * DAY_MS);
      const chartStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));

      const pilotMode = isPilotMode(process.env);
      const [channelSettings] = await tx.select({ voice: businesses.lmcVoiceEnabled, overrides: tenantCapabilityOverrides.capabilities })
        .from(businesses).leftJoin(tenantCapabilityOverrides, eq(tenantCapabilityOverrides.businessId, businesses.id))
        .where(eq(businesses.id, businessId)).limit(1);
      const voice = !pilotMode || channelSettings?.voice === true;
      const email = (!pilotMode || isLmcEmailLeadsEnabled()) && channelSettings?.overrides?.email_automation !== false;
      const sms = channelSettings?.overrides?.sms !== false;
      const aggregateResult = await tx.execute(dashboardAggregatesQuery({
        businessId, currentStart, previousStart, chartStart, includeCalls: voice, includeMessages: !pilotMode && email,
      }));
      const [aggregates] = aggregateResult.rows as unknown as [DashboardAggregates];
      const recentCalls = voice ? await tx.select({ id: calls.id, startedAt: calls.startedAt, status: calls.status, providerDurationSeconds: calls.providerDurationSeconds, endedAt: calls.endedAt, disposition: calls.disposition, reason: conversations.summary, currentIntent: conversations.currentIntent, persistedOutcome: conversationSessions.summary, contactName: contacts.name, contactPhone: contacts.phone }).from(calls).leftJoin(contacts, eq(calls.contactId, contacts.id)).leftJoin(conversations, eq(calls.conversationId, conversations.id)).leftJoin(conversationSessions, and(eq(conversationSessions.callId, calls.id), eq(conversationSessions.businessId, calls.businessId))).where(eq(calls.businessId, businessId)).orderBy(desc(calls.startedAt)).limit(5) : [];
      const upcoming = await tx.select({ id: appointments.id, startsAt: appointments.startsAt, timezone: appointments.timezone, status: appointments.status, sourceChannel: appointments.sourceChannel, contactName: contacts.name, serviceName: services.name, staffName: staff.name }).from(appointments).leftJoin(contacts, eq(appointments.contactId, contacts.id)).leftJoin(services, eq(appointments.serviceId, services.id)).leftJoin(staff, eq(appointments.staffId, staff.id)).where(and(eq(appointments.businessId, businessId), gte(appointments.startsAt, now), notInArray(appointments.status, ["cancelled", "canceled"]))).orderBy(appointments.startsAt).limit(5);
      const liveCallCount = voice ? await tx.select({ count: count() }).from(calls).where(and(eq(calls.businessId, businessId), eq(calls.status, "started"))) : [];
      const handoffConversations = await tx.select({ id: conversations.id, contactName: contacts.name, summary: conversations.summary, currentIntent: conversations.currentIntent, updatedAt: conversations.updatedAt })
        .from(conversations).leftJoin(contacts, eq(conversations.contactId, contacts.id))
        .where(and(eq(conversations.businessId, businessId), eq(conversations.automationState, "human_handoff"),
          email ? undefined : ne(conversations.channel, "email"), sms ? undefined : ne(conversations.channel, "sms")))
        .orderBy(desc(conversations.updatedAt)).limit(6);
      const [number] = voice ? await tx.select({ e164: phoneNumbers.e164, status: phoneNumbers.status, voiceEnabled: phoneNumbers.voiceEnabled })
        .from(phoneNumbers).where(eq(phoneNumbers.businessId, businessId)).orderBy(desc(phoneNumbers.voiceEnabled), phoneNumbers.createdAt).limit(1) : [];
      const limitReached = voice && await isVoiceLimitReachedInTransaction(tx, { businessId, now });
      const limitRequested = limitReached && await hasOpenVoiceLimitRequest({ dispatcher: getDispatcherDatabase().db }, { businessId }).catch(() => false);
      const voiceFollowUps = voice ? await listOpenVoiceFollowUps(tx, businessId) : [];

      const monthlyTotals = new Map((aggregates?.monthlyCalls ?? []).map((bucket) => [bucket.month, bucket.total]));
      const monthlyCalls = Array.from({ length: 12 }, (_, index) => {
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index, 1));
        return {
          monthStart: monthStart.toISOString(),
          total: monthlyTotals.get(utcMonthKey(monthStart)) ?? 0,
        };
      });

      const currentCallsTotal = aggregates?.callsCurrent ?? 0;
      const previousCallsTotal = aggregates?.callsPrevious ?? 0;
      const currentDuration = aggregates?.averageDurationCurrent ?? 0;
      const previousDuration = aggregates?.averageDurationPrevious ?? 0;

      return {
        businessId,
        capabilities: { voice, email, sms },
        phone: voice ? {
          number: number?.e164 ?? null,
          state: !number ? "no_number" : number.status !== "active" || !number.voiceEnabled ? "off" : limitReached ? "limit_reached" : "on",
          limitRequested,
        } : null,
        periodStart: currentStart.toISOString(),
        voiceDays: voice ? aggregates?.voiceDays ?? [] : [],
        failures: voice ? aggregates?.failures ?? [] : [],
        kpis: {
          calls: { total: currentCallsTotal, deltaPercent: percentageDelta(currentCallsTotal, previousCallsTotal) },
          messages: { total: aggregates?.messagesCurrent ?? 0, deltaPercent: percentageDelta(aggregates?.messagesCurrent ?? 0, aggregates?.messagesPrevious ?? 0) },
          appointments: { total: aggregates?.appointmentsCurrent ?? 0, deltaPercent: percentageDelta(aggregates?.appointmentsCurrent ?? 0, aggregates?.appointmentsPrevious ?? 0) },
          averageDuration: { totalSeconds: currentDuration, deltaSeconds: currentDuration - previousDuration },
        },
        liveCalls: Number(liveCallCount[0]?.count ?? 0),
        monthlyCalls,
        recentCalls: recentCalls.map((call) => ({
          id: call.id,
          startedAt: call.startedAt.toISOString(),
          status: call.status,
          durationSeconds: durationSeconds(call),
          contactName: call.contactName,
          contactPhone: call.contactPhone,
          disposition: call.disposition,
          outcome: resolveCallOutcome({ persisted: call.persistedOutcome, currentIntent: call.currentIntent, summary: call.reason, disposition: call.disposition }),
        })),
        actionRequired: [...voiceFollowUps.map((item) => ({
          id: item.id,
          kind: item.metadata?.requestKind === "appointment_request" ? "appointment_request" : "voice_message",
          title: item.title,
          body: item.body,
          urgent: item.metadata?.urgency === "urgent",
          createdAt: item.createdAt.toISOString(),
          callId: item.relatedCallId,
        })), ...handoffConversations.map((conversation) => ({
          id: conversation.id,
          kind: "human_handoff",
          title: conversation.contactName ?? "Human follow-up requested",
          body: conversation.summary ?? conversation.currentIntent ?? "A customer conversation needs an operator response.",
          urgent: false,
          createdAt: conversation.updatedAt.toISOString(),
          conversationId: conversation.id,
        }))].sort((left, right) => Number(right.urgent) - Number(left.urgent) || new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()).slice(0, 20),
        upcoming: upcoming.map((appointment) => ({
          ...appointment,
          startsAt: appointment.startsAt.toISOString(),
        })),
      };
    }, { pilotCapability: "home" }));
  } catch (error) {
    return asApiResponse(error);
  }
}
