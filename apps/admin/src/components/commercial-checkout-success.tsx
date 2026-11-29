"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Clock3 } from "lucide-react";

import { surfaceClassName } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

const states = {
  pending: { title: "Confirming your payment", text: "We’re waiting for Stripe to confirm payment. You can stay here for an update. Please avoid paying again.", icon: Clock3 },
  onboarding: { title: "Payment confirmed", text: "Your subscription payment is confirmed. Lead My Company will follow up about onboarding.", icon: CheckCircle2 },
  paid: { title: "Payment confirmed", text: "Your subscription payment is confirmed. Contact support if you need help with billing or next steps.", icon: CheckCircle2 },
  incomplete: { title: "Payment incomplete", text: "Payment for this checkout wasn’t completed. Use your original offer link or contact support for help.", icon: CircleAlert },
  unavailable: { title: "Confirmation unavailable", text: "Open the confirmation link from checkout or contact support to verify your payment.", icon: CircleAlert },
  waiting: { title: "Payment confirmation is taking longer", text: "You can check again here or contact support if you need help. Please avoid submitting another payment while confirmation is pending.", icon: Clock3 },
};

export function CommercialCheckoutSuccess({ token, legacy }: { token?: string | undefined; legacy: boolean }) {
  const [state, setState] = useState<keyof typeof states>(token ? "pending" : "unavailable");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delays = [1_000, 2_000, 4_000, 8_000, 12_000, 15_000];
    async function check(value: string, count: number) {
      try {
        const response = await fetch(`/api/checkout/confirmation?${legacy ? "offer" : "confirmation"}=${encodeURIComponent(value)}`,
          { cache: "no-store", signal: abort.signal });
        const result = await response.json();
        if (abort.signal.aborted) return;
        if (result.status === "paid" || result.status === "onboarding" || result.status === "incomplete" || (response.status === 404 && result.status === "unavailable")) {
          setState(result.status);
          return;
        }
      } catch {
        if (abort.signal.aborted) return;
      }
      const delay = delays[count];
      if (delay === undefined) setState("waiting");
      else timer = setTimeout(() => void check(value, count + 1), delay);
    }
    void check(token, 0);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [token, legacy, revision]);

  const current = states[state];
  const Icon = current.icon;
  return (
    <main className="mx-auto max-w-xl px-4 py-12 sm:px-8 sm:py-20">
      <section className={cn(surfaceClassName, "p-6 text-center shadow-sm sm:p-9")} aria-live="polite">
        <Icon aria-hidden="true" className={state === "onboarding" || state === "paid" ? "mx-auto size-9 text-emerald-700 dark:text-emerald-400" : "mx-auto size-9 text-muted-foreground"} />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">{current.title}</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">{current.text}</p>
        {state === "waiting" && <Button className="mt-5" variant="outline" onClick={() => {
          setState("pending");
          setRevision((value) => value + 1);
        }}>Check payment status</Button>}
      </section>
    </main>
  );
}
