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

type CostEvent = Awaited<ReturnType<typeof readManagedClientUnitEconomics>>["months"][number]["costReconciliationEvents"][number];
const PAGE = 10;

export function ManagedProviderCostReconciliation({ tenantId, events }: { tenantId: string; events: CostEvent[] }) {
  const { t } = useTranslation("internal");
  const router = useRouter();
  const [saving, setSaving] = useState<string | null>(null);
  if (!events.length) return null;
  async function save(event: CostEvent, form: FormData) {
    setSaving(event.id);
    const value = (name: string) => String(form.get(name) ?? "");
    try {
      await requestJson(`/api/internal/superadmin/clients/${tenantId}/economics/cost-events`, { method: "PATCH", body: JSON.stringify({ eventId: event.id, costUsd: Number(value("costUsd")), basis: value("basis"), pricingSource: value("pricingSource"), pricingVersion: value("pricingVersion"), effectiveDate: value("effectiveDate") }) });
      toast.success(t("money.reconcile.saved")); router.refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : t("common.failed")); }
    finally { setSaving(null); }
  }
  return (
    <section className="flex flex-col gap-3">
      <div><h2 className="type-section-title">{t("money.reconcile.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("money.reconcile.description")}</p></div>
      <Surface className="divide-y">
        {events.slice(0, PAGE).map((event) => (
          <form className="flex flex-col gap-4 px-5 py-4 text-sm" key={event.id} onSubmit={(submitted) => { submitted.preventDefault(); void save(event, new FormData(submitted.currentTarget)); }}>
            <p><span className="font-medium">{t(`money.kind.${event.eventKind}`)}</span> <LocalTime className="text-muted-foreground" value={event.occurredAt} /></p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-[8rem_9rem_minmax(0,1.5fr)_minmax(0,1fr)_10rem_auto] lg:items-end">
              <label className="flex flex-col gap-2 font-medium">{t("money.reconcile.cost")}<Input defaultValue={event.costUsd ?? ""} min={0} name="costUsd" required step="0.000001" type="number" /></label>
              <label className="flex flex-col gap-2 font-medium">{t("money.reconcile.basis")}<NativeSelect className="w-full" defaultValue={event.costBasis === "actual" ? "actual" : "estimated"} name="basis"><NativeSelectOption value="actual">{t("money.reconcile.actual")}</NativeSelectOption><NativeSelectOption value="estimated">{t("money.reconcile.estimated")}</NativeSelectOption></NativeSelect></label>
              <label className="flex flex-col gap-2 font-medium">{t("money.reconcile.source")}<Input defaultValue={event.pricingSource ?? ""} maxLength={500} minLength={4} name="pricingSource" placeholder={t("money.reconcile.sourcePlaceholder")} required /></label>
              <label className="flex flex-col gap-2 font-medium">{t("money.reconcile.version")}<Input defaultValue={event.pricingVersion ?? ""} maxLength={64} name="pricingVersion" /></label>
              <label className="flex flex-col gap-2 font-medium">{t("money.reconcile.date")}<Input defaultValue={event.pricingEffectiveDate ?? ""} name="effectiveDate" type="date" /></label>
              <Button disabled={saving !== null} loading={saving === event.id} loadingLabel={t("common.saving")} type="submit" variant="outline">{t("money.reconcile.save")}</Button>
            </div>
          </form>
        ))}
        {events.length > PAGE ? <p className="px-5 py-3 text-sm text-muted-foreground">{t("money.reconcile.more", { count: events.length - PAGE })}</p> : null}
      </Surface>
    </section>
  );
}
