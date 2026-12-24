"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CircleAlert, CreditCard } from "lucide-react";
import { selectActiveBusiness } from "@/lib/active-business";
import { requestJson } from "@/lib/request-json";
import { Surface } from "./ui/surface";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { estimateImpact, type CallFailure } from "./overview-model";

export function ProblemCalls({ failures, total }: { failures: CallFailure[]; total: number }) {
  const { i18n, t } = useTranslation("dashboard");
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="type-section-title">{t("home.live.incidents", { count: total })}</h2>
        <p className="text-sm text-muted-foreground">{t(total ? "home.live.scope" : "home.live.clear")}</p>
      </div>
      {failures.length > 0 ? <Surface className="divide-y overflow-hidden">
        {failures.map((failure) => (
          <Link className="flex items-center gap-3 px-4 py-3.5 text-[15px] outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5" href={`/calls/${encodeURIComponent(failure.id)}`} key={failure.id}>
            <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
            <span className="flex flex-1 flex-wrap justify-between gap-x-4">
              {t(failure.transfer ? "home.live.transfer" : "home.live.failure")}
              <time className="text-sm text-muted-foreground tabular-nums" dateTime={failure.startedAt}>{new Date(failure.startedAt).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}</time>
            </span>
          </Link>
        ))}
      </Surface> : null}
    </section>
  );
}

type Commercial = { subscriptions: Array<{ status: string; monthlyAmountCents: number; currency: string }> };
type Businesses = { businesses: Array<{ businessId: string; active: boolean; role: string }> };

export function ImpactReport({ businessId, booked, days = 30, pilotMode }: { businessId: string; booked: number; days?: number; pilotMode: boolean }) {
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
  const [values, setValues] = useState({ revenue: "", direct: "", fee: undefined as string | undefined, extras: "0" });
  const fields = { ...values, fee: values.fee ?? suggested };
  const money = new Intl.NumberFormat(i18n.language, { style: "currency", currency: "USD" });
  const cents = (v: string) => Math.round(Number(v) * 100);
  const valid = Object.values(fields).every(v => /^\d{1,9}(\.\d{0,2})?$/.test(v));
  const result = estimateImpact(cents(fields.revenue), cents(fields.direct), cents(fields.fee), cents(fields.extras));
  const roi = valid && result.roi !== null ? result.roi.toLocaleString(i18n.language, { style: "percent", maximumFractionDigits: 1 }) : "—";
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="type-section-title">{t("home.live.paid")}</h2>
        <p className="max-w-prose text-sm text-muted-foreground">{t("home.live.context", { count: booked, days })}</p>
      </div>
      <Surface className="grid overflow-hidden lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4 p-4 sm:p-6">
          {(["revenue", "direct", "fee", "extras"] as const).map((key) => (
            <label className="grid items-center gap-1.5 text-[15px] sm:grid-cols-[minmax(0,1fr)_11rem] sm:gap-4" key={key}>
              {t(`home.live.${key}`)}
              <Input inputMode="decimal" max="999999999.99" min="0" onChange={(event) => setValues({ ...values, [key]: event.target.value })} placeholder="0.00" step="0.01" type="number" value={fields[key]} />
            </label>
          ))}
          {suggested && values.fee === undefined && <p className="text-sm text-muted-foreground">{t("home.live.suggested")}</p>}
        </div>
        <div className="flex flex-col gap-4 border-t bg-muted/50 p-4 sm:p-6 lg:border-t-0 lg:border-l">
          <h3 className="text-[15px]">{t("home.live.net")}</h3>
          <p aria-live="polite" className="font-heading text-4xl leading-none font-semibold break-words tabular-nums">{valid ? money.format(result.net / 100) : "—"}</p>
          {valid ? <dl className="flex flex-col gap-2 border-t pt-4 text-[15px]">
            <div className="flex justify-between gap-4"><dt>{t("home.live.roi")}</dt><dd className="font-semibold tabular-nums">{roi}</dd></div>
            <div className="flex justify-between gap-4"><dt>{t("home.live.total")}</dt><dd className="font-semibold tabular-nums">{money.format(result.cost / 100)}</dd></div>
          </dl> : <p className="text-sm text-muted-foreground">{t("home.live.enter")}</p>}
          <details className="text-sm"><summary className="cursor-pointer font-medium">{t("home.live.how")}</summary><p className="mt-2 text-muted-foreground">{t("home.live.formula")}</p></details>
          {!pilotMode && <Button nativeButton={false} render={<Link href="/settings/plan" />} variant="outline"><CreditCard />{t("home.live.plan")}</Button>}
        </div>
      </Surface>
    </section>
  );
}
