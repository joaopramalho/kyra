"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert } from "lucide-react";

import { CheckoutLoading, CheckoutSummary, type CheckoutPricing } from "@/components/commercial-checkout-layout";
import { CheckoutContactForm } from "@/components/checkout-contact-form";
import { surfaceClassName } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

type Offer = CheckoutPricing & { status: string; canResume: boolean };
const unavailable: Record<string, { heading: string; description: string }> = {
  expired: { heading: "This offer has expired", description: "Ask the person who shared the offer to send a new payment link." },
  revoked: { heading: "This offer was withdrawn", description: "Contact the person who shared the offer if you have questions." },
  unavailable: { heading: "We couldn’t find this offer", description: "Check that you opened the full link supplied with your offer." },
  temporary_error: { heading: "Checkout is temporarily unavailable", description: "Try opening this offer again in a moment." },
  network_error: { heading: "We couldn’t connect to checkout", description: "Check your connection and try again." },
  invalid_discount: { heading: "This offer’s discount can’t be applied", description: "Ask the person who shared the link for an updated offer." },
  invalid_checkout_configuration: { heading: "This offer needs to be updated", description: "Contact the person who shared the link before continuing to payment." },
  rate_limited: { heading: "Please wait a moment", description: "There have been too many requests. Try opening this offer again shortly." },
};

export function PublicCommercialCheckout({ token, canceled }: { token: string; canceled: boolean }) {
  const [result, setResult] = useState<{ offer?: Offer; status: string }>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const endpoint = `/api/checkout/offers/${encodeURIComponent(token)}`;
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: abort.signal });
        const payload = await response.json().catch(() => null);
        if (!abort.signal.aborted) setResult(response.ok && payload ? { offer: payload, status: payload.status } : { status: payload?.status ?? "temporary_error" });
      } catch {
        if (!abort.signal.aborted) setResult({ status: "network_error" });
      }
    }
    void load();
    return () => abort.abort();
  }, [endpoint, revision]);

  const { offer, status } = result;
  const issue = unavailable[status] ?? unavailable.unavailable!;
  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-8 sm:py-14">
      <div className="mb-6 max-w-xl sm:mb-8">
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Review your offer</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground sm:text-base">Review the subscription and one-time charges before continuing to payment.</p>
      </div>
      {status === "loading" ? <CheckoutLoading /> : offer ? (
        <div className="grid gap-5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div className="md:col-start-2 md:row-start-1"><CheckoutSummary pricing={offer} /></div>
          <section className={cn(surfaceClassName, "p-5 shadow-sm sm:p-7 md:col-start-1 md:row-start-1")}>
            {status === "paid" ? (
              <>
                <CheckCircle2 aria-hidden="true" className="size-6 text-emerald-700 dark:text-emerald-400" />
                <h2 className="mt-3 text-xl font-semibold">Payment confirmed</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">This offer has been paid. Contact support if you need help with onboarding or billing.</p>
              </>
            ) : (
              <>
                <h2 className="text-xl font-semibold tracking-tight">{offer.canResume ? "Continue payment" : "Billing contact"}</h2>
                <p className="mb-5 mt-1 text-sm leading-6 text-muted-foreground">{offer.canResume ? "Continue with the contact details already on this offer." : "Use the contact who should receive billing and onboarding information."}</p>
                {canceled && <p className="mb-4 rounded-lg bg-muted p-3 text-sm" role="status">You returned from Stripe before completing checkout. You can continue here.</p>}
                <CheckoutContactForm resume={offer.canResume} submit={(details) => fetch(endpoint, {
                  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(details),
                })} />
                <p className="mt-5 border-t border-border pt-4 text-sm leading-6 text-muted-foreground">After payment is confirmed, Lead My Company will follow up about onboarding.</p>
              </>
            )}
          </section>
        </div>
      ) : (
        <section className={cn(surfaceClassName, "max-w-xl  p-6 shadow-sm")} role="status">
          <CircleAlert aria-hidden="true" className="size-6 text-muted-foreground" />
          <h2 className="mt-3 text-xl font-semibold">{issue.heading}</h2><p className="mt-2 text-sm leading-6 text-muted-foreground">{issue.description}</p>
          {(status === "temporary_error" || status === "network_error" || status === "rate_limited") && <Button variant="outline" className="mt-4" onClick={() => {
            setResult({ status: "loading" });
            setRevision((value) => value + 1);
          }}>Try again</Button>}
        </section>
      )}
    </main>
  );
}
