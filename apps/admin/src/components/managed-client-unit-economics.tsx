import type { readManagedClientUnitEconomics } from "@lobbystack/domain";
import { Surface } from "@/components/ui/surface";
import { ManagedRevenueClassification } from "@/components/managed-revenue-classification";
import { ManagedProviderCostReconciliation } from "@/components/managed-provider-cost-reconciliation";

type Data = Awaited<ReturnType<typeof readManagedClientUnitEconomics>>;
function money(cents: number | null, currency: string | null) {
  if (cents === null || !currency) return "Unavailable";
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase() }).format(cents / 100); }
  catch { return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`; }
}

export function ManagedClientUnitEconomics({ data }: { data: Data }) {
  // Months with nothing recorded only add rows of "Unavailable".
  const months = data.months.filter((month, index) => index === 0 || month.collectedRevenueCents !== null || month.actualProviderCostUsd !== null || month.estimatedProviderCostUsd !== null || month.revenueTransactions.length > 0);
  return <Surface id="unit-economics" className="p-5 sm:p-6">
    <div><h2 className="type-section-title">Revenue and costs</h2><p className="mt-1 text-sm text-muted-foreground">Direct contribution leaves out infrastructure, taxes and unrecorded discounts, so it isn’t net profit.</p></div>
    {!data.billingHistoryAvailable && <p className="mt-4 rounded-md border border-border p-3 text-sm text-muted-foreground">No payments are linked to this client yet.</p>}
    <div className="mt-4 overflow-x-auto">
      <table className="w-full min-w-[1450px] text-left text-sm">
        <thead><tr className="border-b border-border text-xs text-muted-foreground"><th className="py-2 pr-4">Month</th><th className="py-2 pr-4">Collected</th><th className="py-2 pr-4">Recurring</th><th className="py-2 pr-4">Setup fees</th><th className="py-2 pr-4">Other one time</th><th className="py-2 pr-4">Unclassified</th><th className="py-2 pr-4">Discounts</th><th className="py-2 pr-4">Refunds</th><th className="py-2 pr-4">Affiliate commission</th><th className="py-2 pr-4">Actual provider costs</th><th className="py-2 pr-4">Estimated provider costs</th><th className="py-2 pr-4">Shared infrastructure estimate</th><th className="py-2 pr-4">Cost completeness</th><th className="py-2 pr-4">Direct contribution margin</th><th className="py-2">Estimated operating contribution</th></tr></thead>
        <tbody>{months.map((month) => <tr className="border-b border-border/70 align-top" key={month.monthKey}>
          <th className="py-3 pr-4 font-medium">{month.monthKey}</th>
          <td className="py-3 pr-4">{money(month.collectedRevenueCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.recurringRevenueCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.setupFeeRevenueCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.oneTimeRevenueCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.unclassifiedRevenueCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.discountsCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.refundCents, month.currency)}</td>
          <td className="py-3 pr-4">{money(month.affiliateCommissionAccruedCents, month.currency)}{month.affiliateCommissionPaidCents !== null && <span className="block text-xs text-muted-foreground">{money(month.affiliateCommissionPaidCents, month.currency)} paid</span>}</td>
          <td className="py-3 pr-4">{month.actualProviderCostUsd === null ? "Unknown" : `$${month.actualProviderCostUsd.toFixed(4)} USD`}</td>
          <td className="py-3 pr-4">{month.estimatedProviderCostUsd === null ? "Unknown" : `$${month.estimatedProviderCostUsd.toFixed(4)} USD`}</td>
          <td className="py-3 pr-4">{month.estimatedSharedInfraCostUsd === null ? "Unconfigured or unknown" : `$${month.estimatedSharedInfraCostUsd.toFixed(2)} USD`}</td>
          <td className="py-3 pr-4">{month.costCompleteness.replaceAll("_", " ")}<span className="block text-xs text-muted-foreground">{month.missingCostEventCount} missing, {month.unclassifiedCostBasisCount} uncertain</span></td>
          <td className="py-3 pr-4">{month.directContributionUsd === null ? <span className="text-muted-foreground">Unavailable: actual costs incomplete or estimated</span> : <span>${month.directContributionUsd.toFixed(2)} USD<span className="block text-xs text-muted-foreground">actual direct costs before tax</span></span>}</td>
          <td className="py-3">{month.estimatedOperatingContributionUsd === null ? <span className="text-muted-foreground">Unavailable: classify revenue and configure complete cost estimates</span> : <span>${month.estimatedOperatingContributionUsd.toFixed(2)} USD<span className="block text-xs text-muted-foreground">estimated after direct costs and shared infrastructure; before tax and other overhead</span></span>}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="mt-3 text-xs text-muted-foreground">Setup fees and other one time revenue require explicit provider metadata or an internal classification. Unknown revenue remains unclassified and blocks contribution figures. Discounts are displayed separately from amounts collected. Direct contribution requires actual provider costs; estimated operating contribution also requires recorded AI costs and a historical shared infrastructure estimate. Neither measure is net profit.</p>
    <ManagedRevenueClassification tenantId={data.tenantId} transactions={data.months.flatMap((month) => month.revenueTransactions)} />
    <ManagedProviderCostReconciliation tenantId={data.tenantId} events={data.months.flatMap((month) => month.costReconciliationEvents)} />
    <div className="mt-4 grid gap-3 sm:grid-cols-2">{data.months.map((month) => month.providerUsage.length > 0 ? <div className="rounded-lg border border-border p-3" key={`${month.monthKey}-providers`}><h3 className="text-sm font-medium">Provider usage, {month.monthKey}</h3><ul className="mt-2 space-y-1 text-xs text-muted-foreground">{month.providerUsage.map((provider) => <li key={provider.provider}><span className="font-medium text-foreground">{provider.provider}</span> · {provider.eventCount} cost events · {provider.missingCostEventCount} missing, {provider.quantity > 0 ? `${provider.quantity} ${provider.quantityUnit ?? "units"}` : "usage quantity unknown"}{Object.keys(provider.tokens).length > 0 ? ` · tokens ${Object.entries(provider.tokens).map(([name, value]) => `${name}: ${value}`).join(", ")}` : ""}{provider.pricingSources.length > 0 ? ` · ${provider.pricingSources.join(", ")}` : ""}</li>)}</ul></div> : null)}</div>
  </Surface>;
}
