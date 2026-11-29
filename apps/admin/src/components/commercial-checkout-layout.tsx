import Image from "next/image";
import type { ReactNode } from "react";
import { ArrowUpRight, LockKeyhole } from "lucide-react";

import { surfaceClassName } from "@/components/ui/surface";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

export function CheckoutLayout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-muted/25 text-foreground">
      <header className="border-b border-border bg-background">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <div className="flex items-center gap-3">
            <Image alt="" src="/brand/lmc-logo.svg" width={36} height={36} />
            <span className="text-sm font-semibold tracking-tight sm:text-base">Lead My Company</span>
          </div>
          <a className="inline-flex items-center gap-1 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" href="mailto:support@leadmycompany.com">
            Support <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </a>
        </div>
      </header>
      {children}
      <footer className="mx-auto flex max-w-5xl flex-wrap justify-center gap-x-5 gap-y-2 px-4 pb-8 text-sm text-muted-foreground sm:px-8">
        <a className="underline-offset-4 hover:text-foreground hover:underline" href="https://leadmycompany.com/terms/">Terms and conditions</a>
        <a className="underline-offset-4 hover:text-foreground hover:underline" href="https://leadmycompany.com/privacy/">Privacy policy</a>
      </footer>
    </div>
  );
}

export const checkoutMoney = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);

export type CheckoutPricing = {
  planName: string;
  monthlyAmountCents: number;
  setupAmountCents: number;
  discountAmountCents: number;
  amountDueTodayCents: number;
  currency: string;
};

export function CheckoutSummary({ pricing }: { pricing: CheckoutPricing }) {
  const format = (cents: number) => checkoutMoney(cents, pricing.currency);
  return (
    <aside aria-label="Order summary" className={cn(surfaceClassName, "h-fit  p-5 shadow-sm sm:p-7")}>
      <h2 className="text-sm font-medium text-muted-foreground">Order summary</h2>
      <p className="mt-1 break-words text-xl font-semibold tracking-tight">{pricing.planName}</p>
      <dl className="mt-5 space-y-3 border-t border-border pt-5 text-sm">
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">First month</dt><dd className="shrink-0 tabular-nums">{format(pricing.monthlyAmountCents)}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">One-time setup</dt><dd className="shrink-0 tabular-nums">{format(pricing.setupAmountCents)}</dd></div>
        {pricing.discountAmountCents > 0 && <div className="flex justify-between gap-3"><dt className="text-muted-foreground">One-time discount</dt><dd className="shrink-0 text-emerald-700 tabular-nums dark:text-emerald-400">−{format(pricing.discountAmountCents)}</dd></div>}
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border pt-4">
          <dt className="font-semibold">Due today <span className="font-normal text-muted-foreground">{pricing.currency.toUpperCase()}</span></dt>
          <dd className="text-2xl font-semibold tracking-tight tabular-nums">{format(pricing.amountDueTodayCents)}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-1 border-t border-border pt-4"><dt className="text-muted-foreground">Then billed monthly</dt><dd className="font-medium tabular-nums">{format(pricing.monthlyAmountCents)} / month</dd></div>
      </dl>
    </aside>
  );
}

export function CheckoutLoading() {
  return (
    <div className="grid gap-5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]" role="status" aria-busy="true">
      <span className="sr-only">Loading checkout</span>
      {[0, 1].map((panel) => <div key={panel} className={cn(surfaceClassName, "space-y-5  p-5 sm:p-7")}>
        <Skeleton className="h-6 w-2/5" />
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
      </div>)}
    </div>
  );
}

export function StripeCheckoutNotice() {
  return <p className="flex items-center justify-center gap-2 text-center text-xs text-muted-foreground"><LockKeyhole className="size-3.5 shrink-0" aria-hidden="true" /> Payment is completed on Stripe Checkout.</p>;
}
