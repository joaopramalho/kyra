"use client";

import { useState } from "react";
import type { ManagedTenantCapabilities, ManagedTenantCapability } from "@lobbystack/domain";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Surface } from "@/components/ui/surface";

const labels: Record<ManagedTenantCapability, string> = {
  outbound_voice: "Outbound voice",
  sms: "SMS",
  email_automation: "Email automation",
  appointment_booking: "Appointment booking",
  appointment_rescheduling: "Appointment rescheduling",
  website_widget: "Website widget",
};

export function ManagedClientCapabilities({ tenantId, initial }: { tenantId: string; initial: ManagedTenantCapabilities }) {
  const [capabilities, setCapabilities] = useState(initial);
  const [pending, setPending] = useState<ManagedTenantCapability | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function update(capability: ManagedTenantCapability, value: boolean | null) {
    setPending(capability); setError(null);
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/capabilities`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ [capability]: value }) });
      const result = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(result?.error ?? "Capability setting could not be saved.");
      setCapabilities((previous) => ({ ...previous, [capability]: { enabled: value ?? true, overridden: value !== null } }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Capability setting could not be saved."); }
    finally { setPending(null); }
  }
  return <Surface className="p-5 sm:p-6">
    <div><h2 className="type-section-title">Features</h2><p className="mt-1 text-sm text-muted-foreground">Turning a feature off blocks it for this client right away.</p></div>
    <div className="mt-4 divide-y divide-border rounded-lg border border-border">{(Object.keys(labels) as ManagedTenantCapability[]).map((capability) => {
      const setting = capabilities[capability];
      return <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between" key={capability}><div><p className="text-sm font-medium">{labels[capability]}</p><p className="text-sm text-muted-foreground">{setting.overridden ? "Set for this client" : "Default"}</p></div><div className="flex items-center gap-3 sm:flex-row-reverse"><Switch aria-label={labels[capability]} checked={setting.enabled} disabled={pending !== null} onCheckedChange={(enabled) => void update(capability, enabled)} />{setting.overridden && <Button disabled={pending !== null} onClick={() => void update(capability, null)} type="button" variant="ghost">Use default</Button>}</div></div>;
    })}</div>
    <p className="mt-3 text-xs text-muted-foreground">Answering calls is turned on under Going live. Texting also needs a number with SMS and the customer’s consent.</p>
    {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
  </Surface>;
}
