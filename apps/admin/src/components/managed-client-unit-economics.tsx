import type { ReactNode } from "react";
import type { readManagedClientUnitEconomics } from "@lobbystack/domain";

import { ManagedProviderCostReconciliation } from "@/components/managed-provider-cost-reconciliation";
import { ManagedRevenueClassification } from "@/components/managed-revenue-classification";
import { Surface } from "@/components/ui/surface";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { translateInternal } from "@/lib/internal-translations";
import type { SupportedLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";

type Data = Awaited<ReturnType<typeof readManagedClientUnitEconomics>>;
type Month = Data["months"][number];

/** What is known so far, even while some charges are still missing. */
export const knownCost = (month: Pick<Month, "providerUsage">) => {
  const priced = month.providerUsage.filter((usage) => usage.eventCount > usage.missingCostEventCount);
  return priced.length ? priced.reduce((sum, usage) => sum + (usage.costUsd ?? usage.actualCostUsd + usage.estimatedCostUsd), 0) : null;
};

export function ManagedClientUnitEconomics({ data, locale }: { data: Data; locale: SupportedLocale }) {
  const t = (key: string, values?: Record<string, string | number>) => translateInternal(locale, key, values);
  // A month with nothing recorded only adds a row of dashes.
  const months = data.months.filter((month, index) => index === 0 || month.collectedRevenueCents !== null || month.refundCents !== null || knownCost(month) !== null || month.missingCostEventCount > 0);
  const now = months[0]!;
  const usd = (value: number | null) => value === null ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency: "USD", ...(value !== 0 && Math.abs(value) < 0.1 ? { maximumFractionDigits: 4 } : {}) }).format(value);
  const cents = (value: number | null, currency: string | null) => value === null || !currency ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency: currency.toUpperCase() }).format(value / 100);
  const monthName = (key: string) => new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${key}-01T00:00:00Z`));
  const left = (month: Month) => month.estimatedOperatingContributionUsd ?? month.directContributionUsd ?? null;
  const transactions = data.months.flatMap((month) => month.revenueTransactions).filter((transaction) => transaction.category !== "recurring");
  const missing = data.months.flatMap((month) => month.costReconciliationEvents);
  const lines: Array<{ key: string; value: (month: Month) => string }> = [
    { key: "recurring", value: (month) => cents(month.recurringRevenueCents, month.currency) },
    { key: "setup", value: (month) => cents(month.setupFeeRevenueCents, month.currency) },
    { key: "oneTime", value: (month) => cents(month.oneTimeRevenueCents, month.currency) },
    { key: "unclassified", value: (month) => cents(month.unclassifiedRevenueCents, month.currency) },
    { key: "discounts", value: (month) => cents(month.discountsCents, month.currency) },
    { key: "infrastructure", value: (month) => usd(month.estimatedSharedInfraCostUsd) },
    { key: "operating", value: (month) => usd(month.estimatedOperatingContributionUsd) },
  ];
  const costHint = now.missingCostEventCount ? t("money.partial", { count: now.missingCostEventCount }) : now.estimatedProviderCostUsd ? t("money.estimated") : undefined;
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div><h2 className="type-section-title">{t("money.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("money.thisMonth", { month: monthName(now.monthKey) })}{data.billingHistoryAvailable ? "" : `. ${t("money.noPayments")}`}</p></div>
        <Surface>
          <dl className="grid grid-cols-1 gap-px bg-border sm:grid-cols-3">
            <Stat label={t("money.collected")} value={now.collectedRevenueCents === null ? t("money.nothing") : cents(now.collectedRevenueCents, now.currency)} />
            <Stat hint={costHint} label={t("money.cost")} value={knownCost(now) === null ? t("money.nothing") : usd(knownCost(now))} />
            <Stat hint={left(now) === null ? t("money.leftUnknown") : t("money.leftHint")} label={t("money.left")} value={usd(left(now))} />
          </dl>
        </Surface>
      </section>

      <ManagedRevenueClassification tenantId={data.tenantId} transactions={transactions} />
      <ManagedProviderCostReconciliation events={missing} tenantId={data.tenantId} />

      <section className="flex flex-col gap-3">
        <h2 className="type-section-title">{t("money.byMonth")}</h2>
        <Surface><div className="overflow-x-auto">
          <Table>
            <TableHeader><TableRow>{["month", "collected", "refunds", "commission", "costs", "left"].map((column, index) => <TableHead className={cn("px-5", index > 0 && "text-right")} key={column}>{t(`money.column.${column}`)}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{months.map((month) => (
              <TableRow key={month.monthKey}>
                <TableCell className="px-5 font-medium">{monthName(month.monthKey)}</TableCell>
                {[cents(month.collectedRevenueCents, month.currency), cents(month.refundCents, month.currency), cents(month.affiliateCommissionAccruedCents, month.currency), usd(knownCost(month)), usd(left(month))].map((value, index) => <TableCell className="px-5 text-right tabular-nums" key={index}>{value}{index === 3 && month.missingCostEventCount ? <span className="block text-muted-foreground">{t("money.partial", { count: month.missingCostEventCount })}</span> : null}</TableCell>)}
              </TableRow>
            ))}</TableBody>
          </Table>
        </div></Surface>
        <details className="text-sm">
          <summary className="w-fit cursor-pointer font-medium">{t("money.breakdown")}</summary>
          <div className="mt-3 flex flex-col gap-6">
            <Surface><div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow><TableHead className="px-5"><span className="sr-only">{t("money.breakdown")}</span></TableHead>{months.map((month) => <TableHead className="px-5 text-right" key={month.monthKey}>{monthName(month.monthKey)}</TableHead>)}</TableRow></TableHeader>
                <TableBody>{lines.map((line) => <TableRow key={line.key}><TableCell className="px-5">{t(`money.line.${line.key}`)}</TableCell>{months.map((month) => <TableCell className="px-5 text-right tabular-nums" key={month.monthKey}>{line.value(month)}</TableCell>)}</TableRow>)}</TableBody>
              </Table>
            </div></Surface>
            {months.some((month) => month.providerUsage.some((usage) => usage.eventCount)) ? (
              <div className="flex flex-col gap-3"><h3 className="font-medium">{t("money.providerTitle")}</h3>
                {months.filter((month) => month.providerUsage.some((usage) => usage.eventCount)).map((month) => (
                  <div key={month.monthKey}><p className="text-muted-foreground">{monthName(month.monthKey)}</p><ul>{month.providerUsage.filter((usage) => usage.eventCount).map((usage) => <li key={usage.provider}>{t("money.providerRow", { provider: providerName(usage.provider), cost: usd(usage.costUsd ?? knownCost({ providerUsage: [usage] })), count: usage.eventCount })}</li>)}</ul></div>
                ))}
              </div>
            ) : null}
          </div>
        </details>
      </section>
    </div>
  );
}

const brands: Record<string, string> = { openai: "OpenAI", twilio: "Twilio", resend: "Resend", stripe: "Stripe" };
export const providerName = (provider: string) => brands[provider.toLowerCase()] ?? provider;

function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string | undefined }) {
  return <div className="flex flex-col gap-1 bg-card px-5 py-4"><dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-heading text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>{hint ? <dd className="text-sm text-muted-foreground">{hint}</dd> : null}</div>;
}
