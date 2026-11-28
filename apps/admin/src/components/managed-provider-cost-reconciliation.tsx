"use client";

import { useState } from "react";

type Event = { id: string; occurredAt: Date; eventKind: string; provider: string | null; operation: string | null; quantity: number | null; quantityUnit: string | null; costUsd: number | null; costBasis: string; pricingVersion: string | null; pricingSource: string | null; pricingEffectiveDate: string | null };

export function ManagedProviderCostReconciliation({ tenantId, events }: { tenantId: string; events: Event[] }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  async function save(event: Event, form: FormData) {
    setBusy(event.id); setMessage("");
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${encodeURIComponent(tenantId)}/economics/cost-events`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ eventId: event.id, costUsd: Number(form.get("costUsd")), basis: form.get("basis"), pricingSource: form.get("pricingSource"), pricingVersion: form.get("pricingVersion"), effectiveDate: form.get("effectiveDate") }) });
      if (!response.ok) { const body = await response.json().catch(() => ({})) as { error?: string }; throw new Error(body.error ?? "Could not save cost."); }
      window.location.reload();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save cost."); setBusy(null); }
  }
  if (!events.length) return null;
  return <section className="mt-5 rounded-lg border border-border p-4" aria-labelledby="cost-reconciliation-title">
    <h3 id="cost-reconciliation-title" className="text-sm font-semibold">Missing provider costs</h3>
    <p className="mt-1 text-xs text-muted-foreground">Record an actual provider charge or a sourced estimate. Updates are audited and historical assumptions remain attached to the event.</p>
    {message && <p role="alert" className="mt-3 text-sm text-destructive">{message}</p>}
    <div className="mt-3 space-y-3">{events.map((event) => <form key={event.id} action={(form) => void save(event, form)} className="grid gap-2 rounded-md bg-muted/30 p-3 sm:grid-cols-6 sm:items-end">
      <div className="sm:col-span-2"><p className="text-xs font-medium">{event.provider ?? "Unknown provider"} · {event.eventKind.replaceAll("_", " ")}</p><p className="text-xs text-muted-foreground">{event.operation ?? "Operation unknown"} · {new Date(event.occurredAt).toLocaleDateString()} · {event.quantity ?? "?"} {event.quantityUnit ?? "units"}</p></div>
      <label className="text-xs">Cost, USD<input required name="costUsd" type="number" min="0" step="0.000001" defaultValue={event.costUsd ?? ""} className="mt-1 block w-full rounded border border-input bg-background px-2 py-1.5 text-sm" /></label>
      <label className="text-xs">Basis<select name="basis" defaultValue={event.costBasis === "actual" ? "actual" : "estimated"} className="mt-1 block w-full rounded border border-input bg-background px-2 py-1.5 text-sm"><option value="actual">Actual</option><option value="estimated">Estimated</option></select></label>
      <label className="text-xs">Source / assumption<input required name="pricingSource" minLength={4} maxLength={500} defaultValue={event.pricingSource ?? ""} placeholder="Invoice, published rate, assumption" className="mt-1 block w-full rounded border border-input bg-background px-2 py-1.5 text-sm" /></label>
      <div className="sm:col-span-6 grid gap-2 sm:grid-cols-[1fr_1fr_auto]"><label className="text-xs">Pricing version<input name="pricingVersion" maxLength={64} defaultValue={event.pricingVersion ?? ""} placeholder="Optional version" className="mt-1 block w-full rounded border border-input bg-background px-2 py-1.5 text-sm" /></label><label className="text-xs">Effective date<input name="effectiveDate" type="date" defaultValue={event.pricingEffectiveDate ?? undefined} className="mt-1 block w-full rounded border border-input bg-background px-2 py-1.5 text-sm" /></label><button disabled={busy === event.id} className="self-end rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-60">{busy === event.id ? "Saving…" : "Save reconciliation"}</button></div>
    </form>)}</div>
  </section>;
}
