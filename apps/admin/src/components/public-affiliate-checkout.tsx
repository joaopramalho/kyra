"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { CheckoutLoading, CheckoutSummary, checkoutMoney } from "@/components/commercial-checkout-layout";
import { PublicAffiliateInquiry } from "@/components/public-affiliate-inquiry";
import { CheckoutContactForm } from "@/components/checkout-contact-form";
import { surfaceClassName } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

type Plan = { slug: string; name: string; description: string; monthlyAmountCents: number; setupAmountCents: number; currency: string };

export function PublicAffiliateCheckout({ code, canceled }: { code: string; canceled: boolean }) {
  const { t } = useTranslation("affiliate");
  const [inquiryAvailable, setInquiryAvailable] = useState(false);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [slug, setSlug] = useState("");
  const [status, setStatus] = useState("loading");
  const [revision, setRevision] = useState(0);
  const submissionKey = useRef<string | undefined>(undefined);
  const endpoint = `/api/checkout/affiliate/${encodeURIComponent(code)}`;

  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: abort.signal });
        const data = await response.json();
        if (abort.signal.aborted) return;
        if (!response.ok) {
          setStatus(response.status === 404 ? "unavailable" : "retry");
          return;
        }
        setPlans(data.plans);
        setSlug(data.plans[0]?.slug ?? "");
        setInquiryAvailable(Boolean(data.inquiryAvailable));
        setStatus(data.plans.length || data.inquiryAvailable ? "loaded" : "unavailable");
      } catch {
        if (!abort.signal.aborted) setStatus("retry");
      }
    }
    void load();
    return () => abort.abort();
  }, [endpoint, revision]);

  useEffect(() => {
    const visitorKey = "lmc_affiliate_visitor";
    try {
      const visitorId = window.localStorage.getItem(visitorKey) ?? crypto.randomUUID();
      window.localStorage.setItem(visitorKey, visitorId);
      void fetch("/api/affiliate/click", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ referralCode: code, visitorId, sourceUrl: window.location.pathname }) }).catch(() => undefined);
    } catch { /* Checkout is available when the browser blocks local storage. */ }
  }, [code]);

  const selected = plans.find((plan) => plan.slug === slug);
  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-8 sm:py-14">
      <div className="mb-6 sm:mb-8"><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{inquiryAvailable && !selected ? t("pricing.inquiry.heading") : "Choose your plan"}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground sm:text-base">{inquiryAvailable && !selected ? t("pricing.inquiry.intro") : "Select a subscription and review your total before paying."}</p>
      </div>
      {status === "loading" ? <CheckoutLoading /> : selected ? (
        <div className="grid gap-5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <section className={cn(surfaceClassName, "p-5 shadow-sm sm:p-7")}>
            <h2 className="mb-4 text-xl font-semibold tracking-tight">Billing contact</h2>
            {canceled && <p className="mb-4 rounded-lg bg-muted p-3 text-sm" role="status">You returned from Stripe before completing checkout. You can continue here.</p>}
            <CheckoutContactForm submit={(details) => {
              if (!submissionKey.current) {
                const storageKey = `checkout-referral:${code}`;
                try {
                  submissionKey.current = window.sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
                  window.sessionStorage.setItem(storageKey, submissionKey.current);
                } catch {
                  submissionKey.current = crypto.randomUUID();
                }
              }
              return fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" },
                body: JSON.stringify({ ...details, planSlug: selected.slug, idempotencyKey: submissionKey.current }) });
            }}>
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-medium">Subscription plan</legend>
                {plans.map((plan) => (
                  <label className="flex cursor-pointer gap-3 rounded-xl border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary/5" key={plan.slug}>
                    <input className="mt-1 size-4 shrink-0 accent-primary" type="radio" name="plan" value={plan.slug} checked={slug === plan.slug} onChange={() => setSlug(plan.slug)} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap justify-between gap-x-2 text-sm font-medium"><span>{plan.name}</span><span>{checkoutMoney(plan.monthlyAmountCents, plan.currency)} / month</span></span>
                      {plan.description && <span className="mt-1 block break-words text-sm text-muted-foreground">{plan.description}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
            </CheckoutContactForm>
          </section>
          <div className="space-y-3"><CheckoutSummary pricing={{
            ...selected, planName: selected.name, discountAmountCents: 0,
            amountDueTodayCents: selected.monthlyAmountCents + selected.setupAmountCents,
          }} />
            <p className="px-1 text-xs leading-5 text-muted-foreground">The referring affiliate may earn a commission. If you use a promotion code, Stripe shows your updated total before you pay.</p>
          </div>
        </div>
      ) : status !== "loaded" && (
        <section className={cn(surfaceClassName, "max-w-xl  p-6 shadow-sm")}>
          <h2 className="text-xl font-semibold">{status === "retry" ? "We couldn’t load the plans" : "This referral link is unavailable"}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{status === "retry" ? "Check your connection and try again." : "Ask the person who shared the link for help."}</p>
          {status === "retry" && <Button className="mt-4" variant="outline" onClick={() => {
            setStatus("loading");
            setRevision((value) => value + 1);
          }}>Try again</Button>}
        </section>
      )}
      {inquiryAvailable && status === "loaded" && <div className={selected ? "mt-8" : ""}><PublicAffiliateInquiry endpoint={`${endpoint}/inquiry`} /></div>}
    </main>
  );
}
