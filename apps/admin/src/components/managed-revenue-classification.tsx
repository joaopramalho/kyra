"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { readManagedClientUnitEconomics } from "@lobbystack/domain";

type Data = Awaited<ReturnType<typeof readManagedClientUnitEconomics>>;
type Transaction = Data["months"][number]["revenueTransactions"][number];

export function ManagedRevenueClassification({ tenantId, transactions }: { tenantId: string; transactions: Transaction[] }) {
  const router = useRouter();
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (transactions.length === 0) return null;
  const save = async (form: FormData, transactionId: string) => {
    setSavingId(transactionId);
    setError(null);
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/economics`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ transactionId, category: form.get("category"), discountCents: Number(form.get("discountCents") ?? 0) }) });
      if (!response.ok) throw new Error("Could not save revenue classification.");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save revenue classification.");
    } finally {
      setSavingId(null);
    }
  };
  return <section className="mt-5 space-y-3">
    <div><h3 className="text-sm font-medium">Classify one time revenue</h3><p className="text-xs text-muted-foreground">Recurring revenue is detected from its subscription association. Classifications are audit logged.</p></div>
    {transactions.map((transaction) => <form action={(form) => void save(form, transaction.id)} className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1fr_180px_150px_auto] sm:items-center" key={transaction.id}>
      <p className="text-xs text-muted-foreground">{new Date(transaction.occurredAt).toLocaleDateString()} · {transaction.amountCents / 100} {transaction.currency.toUpperCase()} · {transaction.classificationSource}</p>
      <select aria-label="Revenue category" className="h-9 rounded-md border border-input bg-background px-2 text-sm" defaultValue={transaction.category} name="category"><option value="unknown">Unclassified</option><option value="setup_fee">Setup fee</option><option value="other_one_time">Other one time revenue</option></select>
      <input aria-label="Discount in cents" className="h-9 rounded-md border border-input bg-background px-2 text-sm" defaultValue={transaction.discountCents} min={0} name="discountCents" type="number" />
      <button className="h-9 rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50" disabled={savingId === transaction.id} type="submit">{savingId === transaction.id ? "Saving…" : "Save"}</button>
    </form>)}
    {error && <p className="text-sm text-destructive">{error}</p>}
  </section>;
}
