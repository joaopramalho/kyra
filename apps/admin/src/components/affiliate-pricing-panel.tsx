"use client";

import { type FormEvent, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import type { affiliatePricingQuote, listAffiliateCommercialReferrals } from "@lobbystack/domain";
import { resolveLocale } from "@/lib/locale";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { initialUsageDraft, pricingJson, PricingUsageFields, ReferralContactFields, referralDetails, usageFromDraft } from "@/components/commercial-referral-fields";

const endpoint = "/api/affiliate/pricing";
type Quote = ReturnType<typeof affiliatePricingQuote>;
type Referral = Awaited<ReturnType<typeof listAffiliateCommercialReferrals>>[number];

export function AffiliatePricingPanel() {
  const { t, i18n } = useTranslation("affiliate");
  const locale = resolveLocale(i18n.resolvedLanguage, i18n.language);
  const money = (cents: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(cents / 100);
  const number = (value: number) => new Intl.NumberFormat(locale).format(value);
  const queryClient = useQueryClient();
  const referrals = useQuery({ queryKey: ["affiliate-pricing-referrals"], queryFn: () => pricingJson<{ referrals: Referral[] }>(endpoint) });
  const [draft, setDraft] = useState(initialUsageDraft);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState<"quote" | "submit" | null>(null);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  async function calculate() {
    setBusy("quote"); setError(""); setSubmitted(false);
    try {
      const response = await pricingJson<{ quote: Quote }>(endpoint, "POST", usageFromDraft(draft));
      setQuote(response.quote);
    } catch { setError(t("pricing.quoteError")); }
    finally { setBusy(null); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const details = referralDetails(form);
    setBusy("submit"); setError(""); setSubmitted(false);
    try {
      await pricingJson(endpoint, "PUT", { details, usage: usageFromDraft(draft) });
      form.reset();
      setSubmitted(true);
      await queryClient.invalidateQueries({ queryKey: ["affiliate-pricing-referrals"] });
    } catch { setError(t("pricing.submitError")); }
    finally { setBusy(null); }
  }

  return <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
    <Card>
      <CardHeader><CardTitle>{t("pricing.title")}</CardTitle><CardDescription>{t("pricing.approvalNotice")}</CardDescription></CardHeader>
      <CardContent>
        <form className="space-y-5" onSubmit={submit}>
          <fieldset disabled={busy !== null}>
            <PricingUsageFields draft={draft} setDraft={(next) => { setDraft(next); setQuote(null); setSubmitted(false); }} />
          </fieldset>
          <Button type="button" disabled={busy !== null} onClick={() => void calculate()}>
            {t(busy === "quote" ? "pricing.calculating" : "pricing.calculate")}
          </Button>
          {quote && <div className="space-y-3 rounded-xl border bg-muted/35 p-4" aria-live="polite">
            {quote.available && quote.monthlyCents !== null && quote.setupCents !== null && quote.potentialMonthlyCommissionCents !== null
              ? <dl className="grid grid-cols-2 gap-3 text-sm">
                {[[t("pricing.monthly"), money(quote.monthlyCents)], [t("pricing.setup"), money(quote.setupCents)],
                  [t("pricing.voiceMinutes"), number(quote.includedVoiceMinutes)], [t("pricing.commission"), money(quote.potentialMonthlyCommissionCents)]]
                  .map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 font-semibold">{value}</dd></div>)}
              </dl>
              : <p>{t("pricing.quoteUnavailable")}</p>}
            {(quote.callsEstimated || quote.durationEstimated) && <p className="text-sm text-muted-foreground">{t("pricing.estimatedUsage")}</p>}
          </div>}
          <fieldset className="space-y-3 border-t pt-4" disabled={busy === "submit"}>
            <legend className="pr-2 text-base font-semibold">{t("pricing.businessDetails")}</legend>
            <ReferralContactFields />
          </fieldset>
          <Button variant="outline" disabled={busy !== null} type="submit">{t(busy === "submit" ? "pricing.sending" : "pricing.submit")}</Button>
          {submitted && <p role="status" className="text-sm">{t("pricing.received")}</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </form>
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>{t("pricing.pipeline")}</CardTitle></CardHeader>
      <CardContent>
        {referrals.isLoading && <p role="status" className="text-sm text-muted-foreground">{t("pricing.loading")}</p>}
        {referrals.isError && <div className="space-y-2">
          <p role="alert" className="text-sm text-destructive">{t("pricing.loadError")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void referrals.refetch()}>{t("pricing.retry")}</Button>
        </div>}
        {referrals.data?.referrals.length === 0 && <p className="text-sm text-muted-foreground">{t("pricing.empty")}</p>}
        <ul className="divide-y">{referrals.data?.referrals.map((referral) => <li className="space-y-2 py-3 first:pt-0" key={referral.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="break-words font-medium">{referral.businessName}</span>
            <Badge variant="outline">{t(`pricing.statuses.${referral.status}`)}</Badge>
          </div>
          {referral.confirmedCommissionCents !== null ? <p className="text-sm text-muted-foreground">
            {t("pricing.confirmedCommission", { amount: money(referral.confirmedCommissionCents) })}
          </p> : referral.potentialCommissionCents !== null && <p className="text-sm text-muted-foreground">
            {t("pricing.pipelineCommission", { amount: money(referral.potentialCommissionCents) })}
          </p>}
        </li>)}</ul>
      </CardContent>
    </Card>
  </div>;
}
