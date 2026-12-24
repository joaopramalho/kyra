import { and, eq, ne } from "drizzle-orm";

import { calendarConnections, outreachAutomations, withBusinessTransaction } from "@lobbystack/db";

import type { DomainContext } from "./context";

export type ScheduleNeeds = { calendar: boolean; automations: boolean };

/**
 * Which recurring jobs could do anything for this business. Connecting a
 * calendar queues its own first sync, so its schedule can follow a bit later.
 */
export async function loadScheduleNeeds(context: DomainContext, input: { businessId: string }): Promise<ScheduleNeeds> {
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const calendar = await tx.select({ id: calendarConnections.id }).from(calendarConnections).where(and(eq(calendarConnections.businessId, input.businessId), ne(calendarConnections.status, "disconnected"))).limit(1);
    const automations = await tx.select({ id: outreachAutomations.id }).from(outreachAutomations).where(and(eq(outreachAutomations.businessId, input.businessId), eq(outreachAutomations.enabled, true))).limit(1);
    return { calendar: calendar.length > 0, automations: automations.length > 0 };
  });
}
