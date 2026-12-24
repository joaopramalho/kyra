"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { ManagedTenantCapabilities, ManagedTenantCapability } from "@lobbystack/domain";

import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { Switch } from "@/components/ui/switch";
import { requestJson } from "@/lib/request-json";

const features = ["outbound_voice", "sms", "email_automation", "appointment_booking", "appointment_rescheduling", "website_widget"] as const satisfies readonly ManagedTenantCapability[];

export function ManagedClientCapabilities({ tenantId, initial }: { tenantId: string; initial: ManagedTenantCapabilities }) {
  const { t } = useTranslation("internal");
  const [capabilities, setCapabilities] = useState(initial);
  const [pending, setPending] = useState(false);
  async function update(capability: ManagedTenantCapability, value: boolean | null) {
    const previous = capabilities;
    setPending(true); setCapabilities({ ...previous, [capability]: { enabled: value ?? true, overridden: value !== null } });
    try { await requestJson(`/api/internal/superadmin/clients/${tenantId}/capabilities`, { method: "PATCH", body: JSON.stringify({ [capability]: value }) }); }
    catch { setCapabilities(previous); toast.error(t("common.failed")); }
    finally { setPending(false); }
  }
  return (
    <section className="flex flex-col gap-3">
      <div><h2 className="type-section-title">{t("features.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("features.description")} {t("features.note")}</p></div>
      <Surface>
        <ul className="divide-y">{features.map((feature) => (
          <li className="flex min-h-14 items-center justify-between gap-4 px-5 py-3 text-sm" key={feature}>
            <div><p className="font-medium">{t(`features.name.${feature}`)}</p>{capabilities[feature].overridden ? <p className="text-muted-foreground">{t("features.custom")}</p> : null}</div>
            <div className="flex items-center gap-3">
              {capabilities[feature].overridden ? <Button disabled={pending} onClick={() => void update(feature, null)} size="sm" type="button" variant="ghost">{t("features.useDefault")}</Button> : null}
              <Switch aria-label={t(`features.name.${feature}`)} checked={capabilities[feature].enabled} disabled={pending} onCheckedChange={(enabled) => void update(feature, enabled)} />
            </div>
          </li>
        ))}</ul>
      </Surface>
    </section>
  );
}
