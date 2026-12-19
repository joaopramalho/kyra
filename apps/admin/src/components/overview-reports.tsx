"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, CircleAlert, CreditCard } from "lucide-react";
import { selectActiveBusiness } from "@/lib/active-business";
import { requestJson } from "@/lib/request-json";
import { Surface } from "./ui/surface";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { estimateImpact, type CallFailure } from "./overview-model";

export function HealthReport({ failures, total }: { failures: CallFailure[]; total: number }) {
  const { i18n, t } = useTranslation("dashboard");
  return (
    <Surface className="p-5">
      <h2 className="type-section-title">{t("home.live.incidents", { count: total })}</h2>
      <p className="mb-4 text-sm text-muted-foreground">{t("home.live.scope")}</p>
      {failures.map(f => (
        <Link key={f.id} href={`/calls/${encodeURIComponent(f.id)}`} className="flex items-center gap-3 border-t py-4 hover:text-primary">
          <CircleAlert className="size-4 text-destructive" />
          <span className="flex flex-1 flex-wrap justify-between gap-2 text-sm">
            {t(f.transfer ? "home.live.transfer" : "home.live.failure")}
            <time className="text-muted-foreground" dateTime={f.startedAt}>{new Date(f.startedAt).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}</time>
          </span>
          <ArrowUpRight className="size-4" />
        </Link>
      ))}
      {!total && <p className="text-sm">{t("home.live.clear")}</p>}
    </Surface>
  );
}

type Commercial = { subscriptions: Array<{ status: string; monthlyAmountCents: number; currency: string }> };
type Businesses = { businesses: Array<{ businessId: string; active: boolean; role: string }> };

export function ImpactReport({ businessId, booked, pilotMode }: { businessId: string; booked: number; pilotMode: boolean }) {
  const { t, i18n } = useTranslation("dashboard");
  const businesses = useQuery({
    queryKey: ["businesses"], enabled: !pilotMode,
    queryFn: () => requestJson<Businesses>("/api/businesses"),
  });
  const selected = selectActiveBusiness(businesses.data?.businesses);
  const canRead = !pilotMode && selected?.businessId === businessId && ["business_owner", "business_admin"].includes(selected.role);
  const commercial = useQuery({
    queryKey: ["commercial-billing", businessId], enabled: canRead,
    queryFn: () => requestJson<Commercial>(`/api/billing/commercial?businessId=${encodeURIComponent(businessId)}`),
    retry: false,
  });
  const plans = canRead ? commercial.data?.subscriptions.filter(s => s.status === "active") : [];
  const plan = plans?.length === 1 ? plans[0] : null;
  const suggested = plan?.currency.toUpperCase() === "USD" ? String(plan.monthlyAmountCents / 100) : "";
  const [values, setValues] = useState({ revenue: "", direct: "", fee: undefined as string | undefined, extras: "0", estimates: "0" });
  const fields = { ...values, fee: values.fee ?? suggested };
  const money = new Intl.NumberFormat(i18n.language, { style: "currency", currency: "USD" });
  const cents = (v: string) => Math.round(Number(v) * 100);
  const valid = Object.values(fields).every(v => /^\d{1,9}(\.\d{0,2})?$/.test(v));
  const result = estimateImpact(cents(fields.revenue), cents(fields.direct), cents(fields.fee), cents(fields.extras));
  const roi = valid && result.roi !== null ? result.roi.toLocaleString(i18n.language, { style: "percent", maximumFractionDigits: 1 }) : "—";
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Surface className="space-y-4 p-5">
        <h2 className="type-section-title">{t("home.live.paid")}</h2>
        <p className="text-sm text-muted-foreground">{t("home.live.context", { count: booked })}</p>
        {(["revenue", "direct", "fee", "extras", "estimates"] as const).map(key => (
          <label className="grid items-center gap-2 text-sm sm:grid-cols-2" key={key}>
            {t(`home.live.${key}`)}
            <Input type="number" inputMode="decimal" min="0" max="999999999.99" step="0.01" placeholder="0.00" value={fields[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} />
          </label>
        ))}
        {suggested && values.fee === undefined && <p className="text-xs text-muted-foreground">{t("home.live.suggested")}</p>}
      </Surface>
      <Surface className="space-y-5 p-5">
        <h2 className="text-sm font-medium">{t("home.live.net")}</h2>
        <p className="break-words text-3xl font-semibold tracking-tight text-primary" aria-live="polite">{valid ? money.format(result.net / 100) : "—"}</p>
        <div className="flex flex-wrap justify-between gap-2 border-t pt-4">{t("home.live.roi")}<strong>{roi}</strong></div>
        <div className="flex flex-wrap justify-between gap-2">{t("home.live.total")}<strong>{valid ? money.format(result.cost / 100) : "—"}</strong></div>
        {!valid && <p className="text-sm text-muted-foreground">{t("home.live.enter")}</p>}
        <details className="text-sm"><summary className="cursor-pointer">{t("home.live.how")}</summary><p className="mt-2 text-muted-foreground">{t("home.live.formula")}</p></details>
        {!pilotMode && <Button nativeButton={false} render={<Link href="/settings/plan" />} variant="outline"><CreditCard />{t("home.live.plan")}</Button>}
      </Surface>
    </div>
  );
}
