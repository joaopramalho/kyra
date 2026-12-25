"use client";

import { useTranslation } from "react-i18next";

import type { ServiceAddress } from "@lobbystack/shared";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const FIELDS = ["line1", "unit", "city", "region", "postalCode", "country", "instructions"] as const;
const REQUIRED = new Set<string>(["line1", "city", "country"]);

/** Reads the address fields out of a submitted form. Empty optional fields are left out. */
export function readAddress(form: FormData): Record<string, string> {
  return Object.fromEntries(FIELDS.map((key) => [key, String(form.get(key) ?? "").trim()] as const).filter(([key, value]) => REQUIRED.has(key) || Boolean(value)));
}

/** Goes inside a two-column grid. */
export function AddressFields({ address, required = true }: { address?: Partial<ServiceAddress> | null | undefined; required?: boolean }) {
  const { t } = useTranslation("common");
  return FIELDS.map((key) => (
    <label className={cn("flex flex-col gap-1.5 text-sm font-medium", (key === "line1" || key === "instructions") && "col-span-2")} key={key}>
      {t(key === "line1" ? "appointments.address" : `appointments.${key}`)}
      <Input className="ph-mask font-normal" defaultValue={address?.[key] ?? (key === "country" ? "US" : "")} maxLength={key === "country" ? 2 : undefined} name={key} required={required && REQUIRED.has(key)} />
    </label>
  ));
}
