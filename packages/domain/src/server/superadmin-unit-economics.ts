import { and, eq, gte, lt } from "drizzle-orm";
import { affiliateCommissions, billingTransactions, commercialCommissions, commercialCustomers, commercialPayments, platformAdminAuditEvents, unitEconomicsEvents, unitEconomicsRollups, withBusinessTransaction, type Database } from "@lobbystack/db";
import { requirePlatformAdmin } from "../authz";

const paidStatuses = new Set(["paid", "succeeded", "completed"]);
const refundStatuses = new Set([...paidStatuses, "refunded"]);
const monthStart = (key: string) => new Date(`${key}-01T00:00:00.000Z`);
const monthEnd = (key: string) => {
  const start = monthStart(key);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
};
function monthKey(value: Date) { return value.toISOString().slice(0, 7); }
function recentMonthKeys(now: Date, count: number) {
  return Array.from({ length: count }, (_, offset) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    return monthKey(date);
  });
}

/** Private financial view for a verified platform admin. Amounts are kept in source currencies. */
export async function readManagedClientUnitEconomics(
  context: { db: Database; now?: () => Date },
  input: { actorUserId: string; tenantId: string; months?: number },
) {
  const months = Math.min(24, Math.max(1, Math.trunc(input.months ?? 12)));
  const keys = recentMonthKeys(context.now?.() ?? new Date(), months);
  const start = monthStart(keys.at(-1)!);
  const end = monthEnd(keys[0]!);
  return await withBusinessTransaction(context.db, { userId: input.actorUserId, businessId: input.tenantId, actorType: "system" }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const transactions = await tx.select().from(billingTransactions).where(and(eq(billingTransactions.businessId, input.tenantId), gte(billingTransactions.occurredAt, start), lt(billingTransactions.occurredAt, end)));
    const commissions = await tx.select().from(affiliateCommissions).where(and(eq(affiliateCommissions.referredBusinessId, input.tenantId), gte(affiliateCommissions.occurredAt, start), lt(affiliateCommissions.occurredAt, end)));
    const events = await tx.select().from(unitEconomicsEvents).where(and(eq(unitEconomicsEvents.businessId, input.tenantId), gte(unitEconomicsEvents.occurredAt, start), lt(unitEconomicsEvents.occurredAt, end)));
    const rollups = await tx.select().from(unitEconomicsRollups).where(and(eq(unitEconomicsRollups.businessId, input.tenantId), gte(unitEconomicsRollups.monthKey, keys.at(-1)!), lt(unitEconomicsRollups.monthKey, monthKey(monthEnd(keys[0]!)))));
    const stripePayments = await tx.select({ payment: commercialPayments }).from(commercialPayments)
      .innerJoin(commercialCustomers, eq(commercialPayments.customerId, commercialCustomers.id))
      .where(and(eq(commercialCustomers.tenantId, input.tenantId), gte(commercialPayments.occurredAt, start), lt(commercialPayments.occurredAt, end)));
    const stripeCommissions = await tx.select({ commission: commercialCommissions, occurredAt: commercialPayments.occurredAt }).from(commercialCommissions)
      .innerJoin(commercialCustomers, eq(commercialCommissions.customerId, commercialCustomers.id))
      .innerJoin(commercialPayments, eq(commercialCommissions.paymentId, commercialPayments.id))
      .where(and(eq(commercialCustomers.tenantId, input.tenantId), gte(commercialPayments.occurredAt, start), lt(commercialPayments.occurredAt, end)));
    const data = keys.map((key) => {
      const from = monthStart(key), to = monthEnd(key);
      const monthTransactions = transactions.filter((row) => row.occurredAt >= from && row.occurredAt < to);
      const refunds = monthTransactions.filter((row) => row.kind === "refund" && refundStatuses.has(row.status.toLowerCase()));
      const orders = monthTransactions.filter((row) => row.kind === "order" && paidStatuses.has(row.status.toLowerCase()));
      const monthCommissions = commissions.filter((row) => row.occurredAt >= from && row.occurredAt < to && row.voidedAt === null && row.status !== "voided");
      const monthEvents = events.filter((row) => row.occurredAt >= from && row.occurredAt < to);
      const costEvents = monthEvents.filter((row) => ["voice_provider", "sms_provider", "notification_provider", "operator_notification_provider", "voice_ai", "dashboard_ai"].includes(row.eventKind));
      const missingCostEventCount = costEvents.filter((row) => row.costUsd === null).length;
      const pricedCostEventCount = costEvents.length - missingCostEventCount;
      const unclassifiedCostBasisCount = costEvents.filter((row) => row.costUsd !== null && row.costBasis === "unknown").length;
      const providerGroups = new Map<string, { eventCount: number; missingCostEventCount: number; costUsd: number; actualCostUsd: number; estimatedCostUsd: number; quantity: number; quantityUnit: string | null; tokens: Record<string, number>; pricingSources: string[] }>();
      for (const event of monthEvents) {
        const name = event.provider ?? (event.eventKind.includes("ai") ? "openai" : "unknown");
        const group = providerGroups.get(name) ?? { eventCount: 0, missingCostEventCount: 0, costUsd: 0, actualCostUsd: 0, estimatedCostUsd: 0, quantity: 0, quantityUnit: event.quantityUnit, tokens: {}, pricingSources: [] };
        if (["voice_provider", "sms_provider", "notification_provider", "operator_notification_provider", "voice_ai", "dashboard_ai"].includes(event.eventKind)) {
          group.eventCount += 1;
          if (event.costUsd === null) group.missingCostEventCount += 1;
          else {
            group.costUsd += event.costUsd;
            if (event.costBasis === "actual") group.actualCostUsd += event.costUsd;
            if (event.costBasis === "estimated") group.estimatedCostUsd += event.costUsd;
          }
          if (event.pricingSource && !group.pricingSources.includes(event.pricingSource)) group.pricingSources.push(event.pricingSource);
        }
        group.quantity += event.quantity ?? 0;
        group.quantityUnit ??= event.quantityUnit;
        for (const [name, value] of Object.entries(event.tokenUsage ?? {})) group.tokens[name] = (group.tokens[name] ?? 0) + value;
        providerGroups.set(name, group);
      }
      const revenueByCurrency: Record<string, { recurringCents: number; setupFeeCents: number; oneTimeCents: number; unclassifiedCents: number; discountsCents: number }> = {};
      for (const order of orders) {
        const currency = order.currency.toLowerCase();
        const totals = revenueByCurrency[currency] ??= { recurringCents: 0, setupFeeCents: 0, oneTimeCents: 0, unclassifiedCents: 0, discountsCents: 0 };
        if (order.revenueCategory === "recurring" || order.subscriptionId) totals.recurringCents += order.amountCents;
        else if (order.revenueCategory === "setup_fee") totals.setupFeeCents += order.amountCents;
        else if (order.revenueCategory === "other_one_time") totals.oneTimeCents += order.amountCents;
        else totals.unclassifiedCents += order.amountCents;
        totals.discountsCents += order.discountCents;
      }
      const refundsByCurrency: Record<string, number> = {};
      for (const refund of refunds) refundsByCurrency[refund.currency.toLowerCase()] = (refundsByCurrency[refund.currency.toLowerCase()] ?? 0) + Math.abs(refund.amountCents);
      for (const { payment } of stripePayments) {
        if (payment.occurredAt < from || payment.occurredAt >= to) continue;
        const currency = payment.currency.toLowerCase();
        if (payment.kind === "refund" && ["refunded", "partially_refunded"].includes(payment.status)) {
          refundsByCurrency[currency] = (refundsByCurrency[currency] ?? 0) + payment.amountCents;
        }
        if (payment.kind !== "invoice" || payment.status !== "paid") continue;
        const totals = revenueByCurrency[currency] ??= { recurringCents: 0, setupFeeCents: 0, oneTimeCents: 0, unclassifiedCents: 0, discountsCents: 0 };
        // The legacy Stripe ledger stores the amount paid without item-level allocation.
        totals.unclassifiedCents += payment.amountCents;
      }
      const commissionsByCurrency: Record<string, { accruedCents: number; paidCents: number }> = {};
      for (const commission of monthCommissions) {
        const currency = commission.currency.toLowerCase();
        const totals = commissionsByCurrency[currency] ??= { accruedCents: 0, paidCents: 0 };
        totals.accruedCents += commission.commissionCents;
        if (commission.paidAt) totals.paidCents += commission.commissionCents;
      }
      for (const { commission, occurredAt } of stripeCommissions) {
        if (occurredAt < from || occurredAt >= to || ["voided", "disputed"].includes(commission.status)) continue;
        const currency = commission.currency.toLowerCase();
        const totals = commissionsByCurrency[currency] ??= { accruedCents: 0, paidCents: 0 };
        totals.accruedCents += commission.commissionCents;
        if (commission.paidAt) totals.paidCents += commission.commissionCents;
        if (commission.status === "recovered" || commission.status === "reversed") totals.paidCents -= commission.recoveredCents;
      }
      const currencies = new Set([...Object.keys(revenueByCurrency), ...Object.keys(refundsByCurrency), ...Object.keys(commissionsByCurrency)]);
      const currency = currencies.size === 1 ? [...currencies][0]! : null;
      const revenue = currency ? revenueByCurrency[currency] : null;
      const collectedRevenueCents = revenue ? revenue.recurringCents + revenue.setupFeeCents + revenue.oneTimeCents + revenue.unclassifiedCents : null;
      const refundCents = currency ? refundsByCurrency[currency] ?? 0 : null;
      const affiliate = currency ? commissionsByCurrency[currency] ?? { accruedCents: 0, paidCents: 0 } : null;
      const actualCostEvents = costEvents.filter((event) => event.costBasis === "actual");
      const estimatedCostEvents = costEvents.filter((event) => event.costBasis === "estimated");
      const providerCostUsd = costEvents.length === 0 || missingCostEventCount > 0 ? null : costEvents.reduce((sum, event) => sum + event.costUsd!, 0);
      const actualProviderCostUsd = actualCostEvents.length === 0 || actualCostEvents.some((event) => event.costUsd === null) ? null : actualCostEvents.reduce((sum, event) => sum + event.costUsd!, 0);
      const estimatedProviderCostUsd = estimatedCostEvents.length === 0 || estimatedCostEvents.some((event) => event.costUsd === null) ? null : estimatedCostEvents.reduce((sum, event) => sum + event.costUsd!, 0);
      const aiCostEvents = costEvents.filter((event) => ["voice_ai", "dashboard_ai"].includes(event.eventKind));
      const estimatedAiCostUsd = aiCostEvents.length === 0 || aiCostEvents.some((event) => event.costUsd === null) ? null : aiCostEvents.reduce((sum, event) => sum + event.costUsd!, 0);
      const rollup = rollups.find((row) => row.monthKey === key);
      const estimatedSharedInfraCostUsd = rollup?.sharedInfraCostUsd ?? null;
      const costCompleteness = costEvents.length === 0 ? "unknown" : missingCostEventCount === 0 && unclassifiedCostBasisCount === 0 ? "complete_for_recorded_events" : "partial";
      const eligibleForUsdContribution = currency === "usd" && collectedRevenueCents !== null && refundCents !== null && affiliate !== null && providerCostUsd !== null && missingCostEventCount === 0 && unclassifiedCostBasisCount === 0 && revenue?.unclassifiedCents === 0;
      const operatingCostComplete = eligibleForUsdContribution && estimatedSharedInfraCostUsd !== null;
      const estimatedOperatingContributionUsd = operatingCostComplete ? (collectedRevenueCents! - refundCents! - affiliate!.accruedCents) / 100 - providerCostUsd! - estimatedSharedInfraCostUsd! : null;
      const directContributionUsd = eligibleForUsdContribution && actualProviderCostUsd !== null && estimatedCostEvents.length === 0
        ? (collectedRevenueCents! - refundCents! - affiliate!.accruedCents) / 100 - actualProviderCostUsd
        : null;
      return {
        monthKey: key,
        currency,
        collectedRevenueCents,
        recurringRevenueCents: revenue?.recurringCents ?? null,
        setupFeeRevenueCents: revenue?.setupFeeCents ?? null,
        oneTimeRevenueCents: revenue?.oneTimeCents ?? null,
        unclassifiedRevenueCents: revenue?.unclassifiedCents ?? null,
        discountsCents: revenue?.discountsCents ?? null,
        refundCents,
        affiliateCommissionAccruedCents: affiliate?.accruedCents ?? null,
        affiliateCommissionPaidCents: affiliate?.paidCents ?? null,
        providerCostUsd,
        actualProviderCostUsd,
        estimatedProviderCostUsd,
        estimatedAiCostUsd,
        estimatedSharedInfraCostUsd,
        costCompleteness,
        pricedCostEventCount,
        missingCostEventCount,
        unclassifiedCostBasisCount,
        providerUsage: [...providerGroups.entries()].map(([provider, value]) => ({ provider, ...value, costUsd: value.eventCount && value.missingCostEventCount === 0 ? value.costUsd : null })),
        directContributionUsd,
        directContributionStatus: directContributionUsd === null ? "unavailable_incomplete_data" : "actual_direct_contribution_before_shared_infrastructure_and_taxes",
        estimatedOperatingContributionUsd,
        estimatedOperatingContributionStatus: estimatedOperatingContributionUsd === null ? "unavailable_missing_cost_or_revenue_classification" : "estimated_after_direct_costs_and_shared_infrastructure_before_taxes_and_other_overhead",
        discounts: { status: !revenue || revenue.discountsCents === null ? "unknown" : "recorded_separately", note: "Collected revenue reflects amounts paid; stored discounts are shown separately and are not deducted twice." },
        revenueTransactions: orders.map((order) => ({ id: order.id, occurredAt: order.occurredAt, amountCents: order.amountCents, currency: order.currency, category: order.revenueCategory, discountCents: order.discountCents, classificationSource: order.revenueClassificationSource })),
        costReconciliationEvents: costEvents.filter((event) => event.costUsd === null || event.costBasis === "unknown").map((event) => ({ id: event.id, occurredAt: event.occurredAt, eventKind: event.eventKind, provider: event.provider, operation: event.operation, quantity: event.quantity, quantityUnit: event.quantityUnit, costUsd: event.costUsd, costBasis: event.costBasis, pricingVersion: event.pricingVersion, pricingSource: event.pricingSource, pricingEffectiveDate: event.pricingEffectiveDate })),
      };
    });
    const [billing] = await tx.select({ id: billingTransactions.id }).from(billingTransactions).where(eq(billingTransactions.businessId, input.tenantId)).limit(1);
    const [stripeBilling] = await tx.select({ id: commercialPayments.id }).from(commercialPayments)
      .innerJoin(commercialCustomers, eq(commercialPayments.customerId, commercialCustomers.id))
      .where(eq(commercialCustomers.tenantId, input.tenantId)).limit(1);
    return { tenantId: input.tenantId, billingHistoryAvailable: Boolean(billing || stripeBilling), months: data };
  });
}

/** Reconcile one metered provider event with an auditable, source-attributed cost. */
export async function reconcileManagedProviderCost(context: { db: Database; now?: () => Date }, input: {
  actorUserId: string;
  tenantId: string;
  eventId: string;
  costUsd: number;
  basis: "actual" | "estimated";
  pricingSource: string;
  pricingVersion?: string;
  effectiveDate?: string;
  requestId: string;
}) {
  if (!Number.isFinite(input.costUsd) || input.costUsd < 0 || input.costUsd > 1_000_000) throw Object.assign(new Error("Provider cost must be a finite nonnegative USD amount."), { status: 400, code: "invalid_cost" });
  const source = input.pricingSource.trim();
  if (source.length < 4 || source.length > 500) throw Object.assign(new Error("A cost source or estimate assumption is required."), { status: 400, code: "invalid_cost_source" });
  if (input.effectiveDate && !/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate)) throw Object.assign(new Error("Effective date must use YYYY-MM-DD."), { status: 400, code: "invalid_effective_date" });
  const now = context.now?.() ?? new Date();
  return await withBusinessTransaction(context.db, { userId: input.actorUserId, businessId: input.tenantId, actorType: "system" }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [previous] = await tx.select().from(unitEconomicsEvents).where(and(eq(unitEconomicsEvents.id, input.eventId), eq(unitEconomicsEvents.businessId, input.tenantId))).limit(1).for("update");
    if (!previous || !["voice_provider", "sms_provider", "notification_provider", "operator_notification_provider", "voice_ai", "dashboard_ai"].includes(previous.eventKind)) throw Object.assign(new Error("Provider cost event not found."), { status: 404, code: "not_found" });
    const [row] = await tx.update(unitEconomicsEvents).set({ costUsd: input.costUsd, costBasis: input.basis, pricingSource: source, pricingVersion: input.pricingVersion?.trim().slice(0, 64) || "operator_reconciliation", pricingEffectiveDate: input.effectiveDate ?? now.toISOString().slice(0, 10), updatedAt: now }).where(and(eq(unitEconomicsEvents.id, previous.id), eq(unitEconomicsEvents.businessId, input.tenantId))).returning({ id: unitEconomicsEvents.id, costUsd: unitEconomicsEvents.costUsd, costBasis: unitEconomicsEvents.costBasis, pricingSource: unitEconomicsEvents.pricingSource, pricingVersion: unitEconomicsEvents.pricingVersion, pricingEffectiveDate: unitEconomicsEvents.pricingEffectiveDate });
    if (!row) throw Object.assign(new Error("Provider cost event not found."), { status: 404, code: "not_found" });
    await tx.insert(platformAdminAuditEvents).values({ actorUserId: input.actorUserId, action: "managed_client.provider_cost_reconciled", targetType: "unit_economics_event", targetId: row.id, requestId: input.requestId, changes: { tenantId: input.tenantId, previous: { costUsd: previous.costUsd, costBasis: previous.costBasis, pricingSource: previous.pricingSource, pricingVersion: previous.pricingVersion }, current: { costUsd: row.costUsd, costBasis: row.costBasis, pricingSource: row.pricingSource, pricingVersion: row.pricingVersion, pricingEffectiveDate: row.pricingEffectiveDate } }, createdAt: now });
    return row;
  });
}

export async function classifyManagedRevenueTransaction(context: { db: Database; now?: () => Date }, input: {
  actorUserId: string;
  tenantId: string;
  transactionId: string;
  category: "setup_fee" | "other_one_time" | "unknown";
  discountCents: number;
  requestId: string;
}) {
  if (!Number.isInteger(input.discountCents) || input.discountCents < 0 || input.discountCents > 100_000_000) throw Object.assign(new Error("Discount must be a nonnegative amount in cents."), { status: 400, code: "invalid_discount" });
  return await withBusinessTransaction(context.db, { userId: input.actorUserId, businessId: input.tenantId, actorType: "system" }, async (tx) => {
    await requirePlatformAdmin(tx, input.actorUserId);
    const [row] = await tx.update(billingTransactions).set({ revenueCategory: input.category, discountCents: input.discountCents, revenueClassificationSource: "operator", updatedAt: context.now?.() ?? new Date() }).where(and(eq(billingTransactions.id, input.transactionId), eq(billingTransactions.businessId, input.tenantId), eq(billingTransactions.kind, "order"))).returning({ id: billingTransactions.id, revenueCategory: billingTransactions.revenueCategory, discountCents: billingTransactions.discountCents });
    if (!row) throw Object.assign(new Error("Paid revenue transaction not found."), { status: 404, code: "not_found" });
    await tx.insert(platformAdminAuditEvents).values({ actorUserId: input.actorUserId, action: "managed_client.revenue_classified", targetType: "billing_transaction", targetId: row.id, requestId: input.requestId, changes: { tenantId: input.tenantId, revenueCategory: row.revenueCategory, discountCents: row.discountCents }, createdAt: context.now?.() ?? new Date() });
    return row;
  });
}
