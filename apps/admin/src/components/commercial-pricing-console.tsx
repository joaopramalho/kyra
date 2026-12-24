"use client";

import { type FormEvent, useEffect, useId, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import {
  pricingCostKeys, type CommercialPricingInputs, type CommercialPricingSettings, type PricingCostKey,
} from "@lobbystack/contracts";
import type { estimateForCommercialReview, listCommercialReferralsForReview } from "@lobbystack/domain";
import { initialUsageDraft, pricingJson, PricingUsageFields, usageDraftFromInputs, usageFromDraft, type UsageDraft } from "@/components/commercial-referral-fields";
import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { surfaceClassName } from "@/components/ui/surface";
import { Input } from "@/components/ui/input";
import { resolveLocale } from "@/lib/locale";

const endpoint = "/api/internal/superadmin/commercial/referrals";
const referralsKey = ["commercial-referral-review"];
type Snapshot = Awaited<ReturnType<typeof estimateForCommercialReview>>;
type Review = Awaited<ReturnType<typeof listCommercialReferralsForReview>>;
type Referral = Review["referrals"][number];
type RecordedActuals = { monthKey: string; calls: number | null; voiceMinutes: number | null; providerCostCents: number | null; contributionBps: number | null };

export type ReferralOfferDraft = {
  referralId: string; name: string; email: string; expectedVersion: number; expectedReferralUpdatedAt: string; monthlyCents: number; setupCents: number;
  includedVoiceMinutes: number; includedOutboundCalls: number; belowPolicy: boolean;
};

type Assumptions = Omit<CommercialPricingSettings, "costs">;
const policyFields = [
  ["paymentRateBps", 100], ["preMarginBps", 100], ["postMarginBps", 100], ["safetyBufferBps", 100],
  ["monthlyFloorCents", 100], ["roundingIncrementCents", 100], ["setupFeeCents", 100],
  ["leadToCallBps", 100], ["callsPerConvertedLeadHundredths", 100], ["callSeconds", 1],
  ["outboundPer100Inbound", 1], ["transferPer100Inbound", 1], ["outboundCallSeconds", 1], ["transferCallSeconds", 1],
  ["emailsPerLeadHundredths", 100], ["smsSegmentsPerLeadHundredths", 100],
] as const satisfies ReadonlyArray<readonly [keyof Assumptions, number]>;

function settingsFromForm(form: HTMLFormElement): CommercialPricingSettings {
  const data = new FormData(form);
  const read = (key: string, factor: number) => {
    const value = String(data.get(key) ?? "").trim();
    return value ? Math.round(Number(value) * factor) : null;
  };
  return {
    ...Object.fromEntries(policyFields.map(([key, factor]) => [key, read(key, factor)])) as Assumptions,
    costs: Object.fromEntries(pricingCostKeys.map((key) => [key, read(key, 1_000_000)])) as CommercialPricingSettings["costs"],
  };
}

function PricingSettings({ settings }: { settings: Review["settings"] }) {
  const { t } = useTranslation(["affiliate", "internal"]);
  const cache = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true); setError(""); setSaved(false);
    const assumptions = settingsFromForm(event.currentTarget);
    try {
      await pricingJson(endpoint, "PUT", { expectedVersion: settings.version, assumptions });
      await cache.invalidateQueries({ queryKey: referralsKey });
      setSaved(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : t("pricing.loadError")); }
    finally { setSaving(false); }
  }

  return <details className={`${surfaceClassName} p-5`}>
    <summary className="cursor-pointer text-lg font-semibold">{t("internal:pricing.internal.settings")}</summary>
    <form className="mt-4 space-y-5" key={settings.version} onSubmit={save}>
      <p className="text-sm text-muted-foreground">{t("internal:pricing.internal.settingsHelp")}</p>
      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <legend className="mb-3 text-sm font-semibold">{t("internal:pricing.internal.costs")}</legend>
        {pricingCostKeys.map((key) => <label className="space-y-1.5 text-sm" key={key}>
          <span className="font-medium">{t(`internal:pricing.cost.${key}`)}</span>
          <Input name={key} type="number" min="0" step="0.000001" placeholder={t("internal:pricing.internal.unconfigured")}
            defaultValue={settings.assumptions.costs[key] === null ? "" : settings.assumptions.costs[key] / 1_000_000} />
        </label>)}
      </fieldset>
      <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <legend className="mb-3 text-sm font-semibold">{t("internal:pricing.internal.policy")}</legend>
        {policyFields.map(([key, factor]) => <label className="space-y-1.5 text-sm" key={key}>
          <span className="font-medium">{t(`internal:pricing.policy.${key}`)}</span>
          <Input name={key} type="number" min="0" step={1 / factor} placeholder={t("internal:pricing.internal.unconfigured")}
            required={key !== "paymentRateBps" && key !== "setupFeeCents"}
            defaultValue={settings.assumptions[key] === null ? "" : settings.assumptions[key] / factor} />
        </label>)}
      </fieldset>
      <Button type="submit" disabled={saving}>{t(saving ? "internal:pricing.internal.saving" : "internal:pricing.internal.saveSettings")}</Button>
      {saved && <p role="status" className="text-sm">{t("internal:pricing.internal.settingsSaved")}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
  </details>;
}

function estimateOnFile(referral: Referral) {
  return (referral.approval ?? referral.estimate) as Snapshot;
}

function ReviewCalculator({ settingsVersion, referral, onOffer }: { settingsVersion: number; referral?: Referral | undefined; onOffer: (draft: ReferralOfferDraft) => void }) {
  const { t, i18n } = useTranslation(["affiliate", "internal"]);
  const locale = resolveLocale(i18n.resolvedLanguage, i18n.language);
  const money = (value: number | null) => value === null ? "—" : new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(value / 100);
  const percent = (value: number | null) => value === null ? "—" : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(value / 10_000);
  const fmt = (value: number | null) => value === null ? "—" : new Intl.NumberFormat(locale).format(value);
  const cache = useQueryClient();
  const id = useId();
  const historical = referral ? estimateOnFile(referral) : undefined;
  const editable = !referral || (!referral.offerId && !["closed", "converted"].includes(referral.status));
  const [usage, setUsage] = useState<UsageDraft>(historical ? usageDraftFromInputs(historical.inputs) : initialUsageDraft);
  const [monthly, setMonthly] = useState("");
  const [voice, setVoice] = useState("");
  const [outbound, setOutbound] = useState("");
  const [calculate, setCalculate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [requestBody, setRequestBody] = useState<string>();
  useEffect(() => {
    if (!calculate) return;
    const timer = window.setTimeout(() => setRequestBody(JSON.stringify({
      usage: usageFromDraft(usage), referralId: referral?.id,
      proposedMonthlyCents: monthly === "" ? undefined : Math.round(Number(monthly) * 100),
      proposedVoiceMinutes: voice === "" ? undefined : Number(voice),
      proposedOutboundCalls: outbound === "" ? undefined : Number(outbound),
    })), 250);
    return () => window.clearTimeout(timer);
  }, [calculate, monthly, voice, outbound, referral?.id, usage]);
  const quote = useQuery({
    queryKey: ["commercial-price", settingsVersion, requestBody], enabled: Boolean(calculate && requestBody && editable),
    queryFn: () => pricingJson<Snapshot>(endpoint, "POST", JSON.parse(requestBody!)),
  });
  const usageActuals = useQuery({
    queryKey: ["commercial-referral-actuals", referral?.id],
    enabled: Boolean(referral?.tenantId),
    queryFn: () => pricingJson<{ actual: RecordedActuals | null }>(`${endpoint}?actualFor=${referral!.id}`),
  });
  const snapshot = calculate ? quote.data : historical;
  const price = snapshot?.estimate;
  const currentRequest = requestBody && JSON.stringify({
    usage: usageFromDraft(usage), referralId: referral?.id,
    proposedMonthlyCents: monthly === "" ? undefined : Math.round(Number(monthly) * 100),
    proposedVoiceMinutes: voice === "" ? undefined : Number(voice),
    proposedOutboundCalls: outbound === "" ? undefined : Number(outbound),
  }) === requestBody;
  const stale = Boolean(snapshot && snapshot.configuration.version !== settingsVersion);
  const canOffer = editable && calculate && currentRequest && !quote.isFetching && !stale
    && price && price.recommendedMonthlyCents !== null && !price.allowanceExceeded;

  async function review(status: "under_review" | "offer_sent" | "closed", inputs?: CommercialPricingInputs) {
    if (!referral) return;
    const result = await pricingJson<Review>(endpoint, "PATCH", { id: referral.id, status, ...(inputs ? { usage: inputs } : {}) });
    cache.setQueryData(referralsKey, result);
    return result.referrals.find((row) => row.id === referral.id);
  }

  async function update(status: "under_review" | "offer_sent" | "closed", useForOffer = false) {
    if (!referral) return;
    setSaving(true); setError("");
    try {
      const reviewed = await review(status, editable && status === "under_review" ? usageFromDraft(usage) : undefined);
      if (useForOffer && reviewed && snapshot && price?.proposedMonthlyCents != null && price.setupFeeCents != null) {
        onOffer({ referralId: referral.id, name: referral.businessName, email: referral.email,
          expectedVersion: snapshot.configuration.version, expectedReferralUpdatedAt: String(reviewed.updatedAt), monthlyCents: price.proposedMonthlyCents,
          setupCents: price.setupFeeCents, includedVoiceMinutes: voice === "" ? price.usage.voiceMinutes : Number(voice),
          includedOutboundCalls: outbound === "" ? price.usage.outboundAllowance : Number(outbound), belowPolicy: price.belowPolicy });
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : t("pricing.loadError")); }
    finally { setSaving(false); }
  }

  const metrics = price ? [
    ["leads", fmt(price.usage.leads)], ["inboundCalls", fmt(price.usage.inboundCalls)], ["voiceMinutes", fmt(price.usage.voiceMinutes)],
    ["outboundAllowance", fmt(price.usage.outboundAllowance)], ["buffer", money(price.bufferCents)], ["operating", money(price.operatingCents)],
    ["minimum", money(price.minimumMonthlyCents)], ["recommended", money(price.recommendedMonthlyCents)], ["proposed", money(price.proposedMonthlyCents)],
    ["processing", money(price.processingFeeCents)], ["commission", money(price.commissionCents)], ["setup", money(price.setupFeeCents)],
    ["before", `${money(price.beforeCommissionCents)} · ${percent(price.preMarginBps)}`],
    ["after", `${money(price.afterCommissionCents)} · ${percent(price.postMarginBps)}`],
  ] : [];

  return <div className="space-y-5">
    {referral && <div className="space-y-1 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-3"><h3 className="font-semibold">{referral.businessName}</h3><StatusPill tone="neutral">{t(`pricing.statuses.${referral.status}`)}</StatusPill></div>
      <p className="break-words text-sm text-muted-foreground">{referral.contactName} · {referral.email} · {referral.phone} · {referral.industry}</p>
      <p className="text-sm text-muted-foreground">{t("internal:pricing.internal.attributed", { code: referral.referralCode })}</p>
      {referral.tenantId && <Link className="text-sm underline" href={`/internal/clients/${referral.tenantId}?tab=money`}>{t("internal:pricing.internal.actual")}</Link>}
    </div>}
    {editable && <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); setCalculate(true); }}>
      <PricingUsageFields draft={usage} setDraft={setUsage} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[[monthly, setMonthly, "proposed", "0.01"], [voice, setVoice, "voiceMinutes", "1"], [outbound, setOutbound, "outboundAllowance", "1"]].map(([value, setter, key, step], index) =>
          <div className="space-y-1.5" key={String(key)}>
            <label className="text-sm font-medium" htmlFor={`${id}-${index}`}>{t(`internal:pricing.metrics.${String(key)}`)}</label>
            <Input id={`${id}-${index}`} type="number" min="0" step={String(step)} value={String(value)}
              placeholder={t("internal:pricing.internal.useRecommended")} onChange={(event) => (setter as (value: string) => void)(event.target.value)} />
          </div>)}
      </div>
      <Button type="submit" disabled={quote.isFetching}>{t(quote.isFetching ? "pricing.calculating" : "pricing.calculate")}</Button>
    </form>}
    {stale && <p role="status" className="rounded-lg border bg-muted p-3 text-sm">{t("internal:pricing.internal.stale")}</p>}
    {quote.isError && <p role="alert" className="text-sm text-destructive">{quote.error.message}</p>}
    {price && <div className="space-y-4 rounded-xl border bg-muted/30 p-4">
      {price.missing.length > 0 && <p role="status" className="text-sm">{t("internal:pricing.internal.missing", {
        fields: price.missing.map((key) => (pricingCostKeys as ReadonlyArray<string>).includes(key) ? t(`internal:pricing.cost.${key}`) : t(`internal:pricing.policy.${key}`)).join(", "),
      })}</p>}
      {price.unavailable.length > 0 && <p role="status" className="text-sm">{t("internal:pricing.internal.unavailable", { fields: price.unavailable.map((key) => t(`pricing.capability.${key}`)).join(", ") })}</p>}
      {(price.impossible || price.priceOutOfRange) && <p role="alert" className="text-sm text-destructive">{t("internal:pricing.internal.invalidPolicy")}</p>}
      {price.belowPolicy && <p role="status" className="text-sm font-medium text-destructive">{t("internal:pricing.internal.belowPolicy")}</p>}
      {price.allowanceExceeded && <p role="status" className="text-sm font-medium text-destructive">{t("internal:pricing.internal.allowanceExceeded")}</p>}
      {(price.usage.callsEstimated || price.usage.durationEstimated) && <p className="text-sm text-muted-foreground">{t("pricing.estimatedUsage")}</p>}
      <dl className="grid grid-cols-2 gap-3 text-sm xl:grid-cols-4">
        {metrics.map(([key, value]) => <div key={key}><dt className="text-muted-foreground">{t(`internal:pricing.metrics.${key}`)}</dt><dd className="mt-0.5 font-semibold tabular-nums">{value}</dd></div>)}
      </dl>
      <details><summary className="cursor-pointer text-sm font-medium">{t("internal:pricing.internal.breakdown")}</summary>
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
          {pricingCostKeys.map((key: PricingCostKey) => <div key={key}><dt className="text-muted-foreground">{t(`internal:pricing.cost.${key}`)}</dt><dd>{price.missing.includes(key) ? "—" : money(Math.round(price.costMicros[key] / 10_000))}</dd></div>)}
        </dl>
      </details>
    </div>}
    {usageActuals.data?.actual && historical && <div className="space-y-2 rounded-lg border p-4">
      <h4 className="font-semibold">{t("internal:pricing.internal.actualHeading", { month: usageActuals.data.actual.monthKey })}</h4>
      <p className="text-sm text-muted-foreground">{t("internal:pricing.internal.actualHelp")}</p>
      <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        <div><dt>{t("internal:pricing.metrics.inboundCalls")}</dt><dd>{fmt(historical.estimate.usage.inboundCalls)} / {fmt(usageActuals.data.actual.calls)}</dd></div>
        <div><dt>{t("internal:pricing.metrics.voiceMinutes")}</dt><dd>{fmt(historical.estimate.usage.voiceMinutes)} / {fmt(usageActuals.data.actual.voiceMinutes)}</dd></div>
        <div><dt>{t("internal:pricing.internal.providerComparison")}</dt><dd>{money(Math.round(pricingCostKeys.slice(0, 9).reduce((sum, key) => sum + historical.estimate.costMicros[key], 0) / 10_000))} / {money(usageActuals.data.actual.providerCostCents)}</dd></div>
        <div><dt>{t("internal:pricing.internal.contributionComparison")}</dt><dd>{percent(historical.estimate.postMarginBps)} / {percent(usageActuals.data.actual.contributionBps)}</dd></div>
      </dl>
    </div>}
    {usageActuals.isError && <p role="alert" className="text-sm text-destructive">{t("internal:pricing.internal.actualUnavailable")}</p>}
    {referral && referral.status !== "converted" && <div className="flex flex-wrap gap-2">
      {editable && <Button type="button" variant="outline" disabled={saving} onClick={() => void update("under_review")}>{t("internal:pricing.internal.saveReview")}</Button>}
      {canOffer && <Button type="button" disabled={saving} onClick={() => void update("under_review", true)}>{t("internal:pricing.internal.useOffer")}</Button>}
      {referral.offerId && referral.status !== "offer_sent" && referral.status !== "closed" && <Button type="button" variant="outline" disabled={saving} onClick={() => void update("offer_sent")}>{t("internal:pricing.internal.markSent")}</Button>}
      {referral.status !== "closed" && <Button type="button" variant="ghost" disabled={saving} onClick={() => void update("closed")}>{t("internal:pricing.internal.close")}</Button>}
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}

export function CommercialPricingConsole({ onOffer }: { onOffer: (draft: ReferralOfferDraft) => void }) {
  const { t } = useTranslation(["affiliate", "internal"]);
  const referralPickerId = useId();
  const [selectedId, setSelectedId] = useState("");
  const query = useQuery({ queryKey: referralsKey, queryFn: () => pricingJson<Review>(endpoint) });
  if (query.isLoading) return <p role="status" className="text-sm text-muted-foreground">{t("pricing.loading")}</p>;
  if (!query.data) return <div className="space-y-2">
    <p role="alert" className="text-sm text-destructive">{t("pricing.loadError")}</p>
    <Button type="button" variant="outline" onClick={() => void query.refetch()}>{t("pricing.retry")}</Button>
  </div>;
  const { settings, referrals } = query.data;
  const referral = referrals.find((item) => item.id === selectedId);
  return <div className="space-y-4">
    <PricingSettings settings={settings} />
    <Card>
      <CardHeader><CardTitle>{t("internal:pricing.internal.title")}</CardTitle><CardDescription>{t("internal:pricing.internal.description")}</CardDescription></CardHeader>
      <CardContent className="space-y-5">
        <div className="max-w-lg space-y-1.5 text-sm">
          <label className="block font-medium" htmlFor={referralPickerId}>{t("pricing.pipeline")}</label>
          <NativeSelect id={referralPickerId} className="w-full" value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>
            <NativeSelectOption value="">{t("internal:pricing.internal.standalone")}</NativeSelectOption>
            {referrals.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.businessName} · {t(`pricing.statuses.${item.status}`)}</NativeSelectOption>)}
          </NativeSelect>
        </div>
        <ReviewCalculator key={referral?.id ?? "standalone"} referral={referral} settingsVersion={settings.version} onOffer={onOffer} />
      </CardContent>
    </Card>
  </div>;
}
