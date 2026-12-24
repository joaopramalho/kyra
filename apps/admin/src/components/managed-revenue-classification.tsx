"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { readManagedClientUnitEconomics } from "@lobbystack/domain";

import { LocalTime } from "@/components/operator/local-time";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { requestJson } from "@/lib/request-json";

type Transaction = Awaited<ReturnType<typeof readManagedClientUnitEconomics>>["months"][number]["revenueTransactions"][number];

export function ManagedRevenueClassification({ tenantId, transactions }: { tenantId: string; transactions: Transaction[] }) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const [saving, setSaving] = useState<string | null>(null);
  if (!transactions.length) return null;
  async function save(form: FormData, transactionId: string) {
    setSaving(transactionId);
    try {
      await requestJson(`/api/internal/superadmin/clients/${tenantId}/economics`, { method: "PATCH", body: JSON.stringify({ transactionId, category: form.get("category"), discountCents: Math.round(Number(form.get("discount") || 0) * 100) }) });
      toast.success(t("money.classify.saved")); router.refresh();
    } catch { toast.error(t("common.failed")); }
    finally { setSaving(null); }
  }
  return (
    <section className="flex flex-col gap-3">
      <div><h2 className="type-section-title">{t("money.classify.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("money.classify.description")}</p></div>
      <Surface className="divide-y">{transactions.map((transaction) => (
        <form className="grid grid-cols-1 gap-4 px-5 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_14rem_9rem_auto] sm:items-end" key={transaction.id} onSubmit={(event) => { event.preventDefault(); void save(new FormData(event.currentTarget), transaction.id); }}>
          <div className="self-center"><p className="font-medium tabular-nums">{new Intl.NumberFormat(i18n.language, { style: "currency", currency: transaction.currency.toUpperCase() }).format(transaction.amountCents / 100)}</p><p className="text-muted-foreground"><LocalTime format="date" value={transaction.occurredAt} /></p></div>
          <label className="flex flex-col gap-2 font-medium">{t("money.classify.category")}<NativeSelect className="w-full" defaultValue={transaction.category} name="category">{["unknown", "setup_fee", "other_one_time"].map((category) => <NativeSelectOption key={category} value={category}>{t(`money.classify.${category}`)}</NativeSelectOption>)}</NativeSelect></label>
          <label className="flex flex-col gap-2 font-medium">{t("money.classify.discount")}<Input defaultValue={(transaction.discountCents / 100).toFixed(2)} min={0} name="discount" step="0.01" type="number" /></label>
          <Button disabled={saving !== null} loading={saving === transaction.id} loadingLabel={t("common.saving")} type="submit" variant="outline">{t("money.classify.save")}</Button>
        </form>
      ))}</Surface>
    </section>
  );
}
