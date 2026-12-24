import { and, eq, gt, inArray, lt } from "drizzle-orm";

import { enqueueOutbox, notifications, operatorNotificationDeliveries, withBusinessTransaction } from "@lobbystack/db";

import type { DomainContext } from "./context";

// Every try touches its row, and tries are never more than 15 minutes apart
// (NOTIFICATION_RETRY_MAX_DELAY_MS), so a row this quiet has no live job.
const STRANDED_AFTER_MS = 30 * 60_000;
// Older than this, an alert is history rather than news. The last round adds
// about 6.5 hours, which keeps every try inside the 24 hours that Resend
// remembers an idempotency key for.
const GIVE_UP_AFTER_MS = 16 * 60 * 60_000;
const BATCH = 100;

/**
 * Queues owner alerts and appointment messages again when nothing is sending
 * them, for example after Redis lost the job. The row is the source of truth.
 */
export async function requeueStrandedNotifications(context: DomainContext, input: { businessId: string; now?: Date }): Promise<number> {
  const now = input.now ?? new Date();
  const quietSince = new Date(now.getTime() - STRANDED_AFTER_MS);
  const oldest = new Date(now.getTime() - GIVE_UP_AFTER_MS);
  return await withBusinessTransaction(context.db, { businessId: input.businessId, actorType: "worker" }, async (tx) => {
    const alerts = await tx.select({ id: operatorNotificationDeliveries.id }).from(operatorNotificationDeliveries).where(and(
      eq(operatorNotificationDeliveries.businessId, input.businessId),
      inArray(operatorNotificationDeliveries.status, ["pending", "processing"]),
      gt(operatorNotificationDeliveries.scheduledFor, oldest),
      lt(operatorNotificationDeliveries.scheduledFor, quietSince),
      lt(operatorNotificationDeliveries.updatedAt, quietSince),
    )).limit(BATCH).for("update", { skipLocked: true });
    const messages = await tx.select({ id: notifications.id }).from(notifications).where(and(
      eq(notifications.businessId, input.businessId),
      inArray(notifications.status, ["pending", "processing"]),
      gt(notifications.scheduledFor, oldest),
      lt(notifications.scheduledFor, quietSince),
      lt(notifications.updatedAt, quietSince),
    )).limit(BATCH).for("update", { skipLocked: true });
    // The finished or lost job keeps the original key, so each round needs its own.
    const round = `requeue:${now.getTime()}`;
    if (alerts.length) await tx.update(operatorNotificationDeliveries).set({ status: "pending", updatedAt: now }).where(inArray(operatorNotificationDeliveries.id, alerts.map(({ id }) => id)));
    if (messages.length) await tx.update(notifications).set({ status: "pending", updatedAt: now }).where(inArray(notifications.id, messages.map(({ id }) => id)));
    for (const { id } of alerts) await enqueueOutbox(tx, { topic: "notification.dispatch", businessId: input.businessId, aggregateType: "operator_notification_delivery", aggregateId: id, dedupeKey: `operator-notification:${id}:dispatch:${round}`, payload: { operatorDeliveryId: id } });
    for (const { id } of messages) await enqueueOutbox(tx, { topic: "notification.dispatch", businessId: input.businessId, aggregateType: "notification", aggregateId: id, dedupeKey: `notification:${id}:dispatch:${round}`, payload: { notificationId: id } });
    return alerts.length + messages.length;
  });
}
