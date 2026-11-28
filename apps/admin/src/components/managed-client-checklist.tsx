"use client";

import { useState } from "react";
import { CheckCircle2, Circle, LoaderCircle } from "lucide-react";
import { Surface } from "@/components/ui/surface";

const labels = {
  paymentConfirmed: "Payment confirmed",
  tenantCreated: "Tenant created",
  ownerInvited: "Owner invited",
  businessConfigured: "Business configuration completed",
  calendarConnected: "Google Calendar connected",
  phoneAssigned: "Phone number assigned",
  voiceEnabled: "Voice enabled",
  inboundCallVerified: "Inbound call verified",
  appointmentBookingVerified: "Appointment booking verified",
  customerReady: "Customer ready",
} as const;

type Items = Record<keyof typeof labels, boolean>;

export function ManagedClientChecklist({ tenantId, initial }: { tenantId: string; initial: Items }) {
  const [items, setItems] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function toggle(key: keyof Items) {
    const next = { ...items, [key]: !items[key] };
    setItems(next); setSaving(true); setError(null);
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/checklist`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: next }) });
      if (!response.ok) throw new Error("Could not save the checklist.");
    } catch (cause) {
      setItems(items); setError(cause instanceof Error ? cause.message : "Could not save the checklist.");
    } finally { setSaving(false); }
  }
  return <Surface className="p-5 sm:p-6"><div className="flex items-center justify-between gap-4"><div><h2 className="text-lg font-semibold">Manual onboarding checklist</h2><p className="mt-1 text-sm text-muted-foreground">Operator confirmations are stored separately from tenant activation and billing state.</p></div>{saving && <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Saving" />}</div><div className="mt-4 grid gap-2 sm:grid-cols-2">{(Object.keys(labels) as Array<keyof Items>).map((key) => <button className="flex items-center gap-2 rounded-lg border border-border p-3 text-left text-sm hover:bg-muted/40" key={key} onClick={() => void toggle(key)} type="button" disabled={saving}>{items[key] ? <CheckCircle2 className="size-4 text-emerald-600" /> : <Circle className="size-4 text-muted-foreground" />}{labels[key]}</button>)}</div>{error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}</Surface>;
}
