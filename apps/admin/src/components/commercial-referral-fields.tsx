"use client";

import { useId } from "react";
import { useTranslation } from "react-i18next";

import { pricingCapabilities, type CommercialPricingInputs, type PricingCapability } from "@lobbystack/contracts";
import { Input } from "@/components/ui/input";

export type UsageDraft = {
  leads: string; inboundCalls: string; callSeconds: string; locations: string; capabilities: PricingCapability[]; requirements: string;
};

export const initialUsageDraft: UsageDraft = {
  leads: "", inboundCalls: "", callSeconds: "", locations: "1", capabilities: ["voice"], requirements: "",
};

export function usageFromDraft(draft: UsageDraft): CommercialPricingInputs {
  const optional = (value: string) => value === "" ? null : Number(value);
  return { ...draft, leads: optional(draft.leads), inboundCalls: optional(draft.inboundCalls), callSeconds: optional(draft.callSeconds), locations: Number(draft.locations) };
}

export function usageDraftFromInputs(input: CommercialPricingInputs): UsageDraft {
  const field = (value: number | null) => value === null ? "" : String(value);
  return { ...input, leads: field(input.leads), inboundCalls: field(input.inboundCalls), callSeconds: field(input.callSeconds), locations: String(input.locations) };
}

export async function pricingJson<T>(endpoint: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(endpoint, {
    method, cache: "no-store", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : "Request failed.");
  return result as T;
}

export function PricingUsageFields({ draft, setDraft, compact = false }: {
  draft: UsageDraft; setDraft: (draft: UsageDraft) => void; compact?: boolean;
}) {
  const { t } = useTranslation("affiliate");
  const id = useId();
  const numberFields = [
    ["leads", 0, 100_000], ["inboundCalls", 0, 100_000], ["callSeconds", 1, 3_600], ["locations", 1, 1_000],
  ] as const;
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2">
      {numberFields.slice(0, compact ? 2 : 4).map(([key, min, max]) => <div className="space-y-1.5" key={key}>
        <label className="text-sm font-medium" htmlFor={`${id}-${key}`}>{t(`pricing.fields.${key}`)}</label>
        <Input id={`${id}-${key}`} type="number" min={min} max={max} value={draft[key]} required={key === "locations"}
          onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
      </div>)}
    </div>
    {!compact && <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
      <legend className="mb-2 text-sm font-medium">{t("pricing.capabilities")}</legend>
      {pricingCapabilities.map((key) => <label className="flex items-center gap-2 text-sm" key={key}>
        <input type="checkbox" className="size-4 accent-primary" disabled={key === "sms" && !draft.capabilities.includes(key)}
          checked={draft.capabilities.includes(key)} onChange={(event) => setDraft({
            ...draft, capabilities: event.target.checked ? [...draft.capabilities, key] : draft.capabilities.filter((value) => value !== key),
          })} />
        {t(`pricing.capability.${key}`)}
      </label>)}
    </fieldset>}
    <div className="space-y-1.5">
      <label className="text-sm font-medium" htmlFor={`${id}-requirements`}>{t("pricing.fields.requirements")}</label>
      <textarea className="min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
        id={`${id}-requirements`} maxLength={2_000} value={draft.requirements}
        onChange={(event) => setDraft({ ...draft, requirements: event.target.value })} />
    </div>
  </div>;
}

const contactFields = [
  ["businessName", "text", "organization", 180], ["contactName", "text", "name", 180],
  ["email", "email", "email", 254], ["phone", "tel", "tel", 32], ["industry", "text", "off", 120],
] as const;
export function ReferralContactFields() {
  const { t } = useTranslation("affiliate");
  const id = useId();
  return <div className="grid gap-3 sm:grid-cols-2">
    {contactFields.map(([key, type, autocomplete, maxLength]) => <div className="space-y-1.5" key={key}>
      <label className="text-sm font-medium" htmlFor={`${id}-${key}`}>{t(`pricing.fields.${key}`)}</label>
      <Input id={`${id}-${key}`} name={key} type={type} autoComplete={autocomplete} maxLength={maxLength} required />
    </div>)}
  </div>;
}

export function referralDetails(form: HTMLFormElement) {
  const formData = new FormData(form);
  return Object.fromEntries(contactFields.map(([key]) => [key, String(formData.get(key) ?? "")]));
}
