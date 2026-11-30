"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, LoaderCircle } from "lucide-react";

import { StripeCheckoutNotice } from "@/components/commercial-checkout-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const checkoutMessages: Record<string, string> = {
  expired: "This offer has expired or is too close to expiration. Ask the person who shared the link for a new offer.",
  revoked: "This offer was withdrawn. Contact the person who shared the link for help.",
  paid: "A payment has already been confirmed. Contact support if you need help with your subscription.",
  unavailable: "This checkout link is unavailable. Check the link or contact support.",
  in_progress: "An earlier checkout is still being verified. Try again in a moment or contact support if the issue continues.",
  invalid_details: "Check your name and email and try again.",
  invalid_discount: "This offer’s discount can’t be applied. Ask the person who shared the link for an updated offer.",
  invalid_checkout_configuration: "This offer needs to be updated before you can pay. Contact the person who shared the link.",
  provider_unavailable: "Stripe Checkout is temporarily unavailable. Your details are still here. Please try again shortly.",
  temporary_error: "Checkout is temporarily unavailable. Your details are still here. Please try again shortly.",
  rate_limited: "Too many attempts. Wait a moment and try again.",
};

export function CheckoutContactForm({ submit, children, resume = false }: {
  submit: (details: { name: string; email: string }) => Promise<Response>;
  children?: ReactNode;
  resume?: boolean;
}) {
  const router = useRouter();
  const [fieldErrors, setFieldErrors] = useState<{ name?: string | undefined; email?: string | undefined }>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
    const email = String(data.get("email") ?? "").trim();
    if (!resume) {
      const validation = {
        ...(!name ? { name: "Enter your name or company name." } : {}),
        ...(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { email: "Enter a valid email address." } : {}),
      };
      setFieldErrors(validation);
      if (Object.keys(validation).length > 0) {
        (form.elements.namedItem("name" in validation ? "name" : "email") as HTMLInputElement | null)?.focus();
        return;
      }
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await submit({ name, email });
      const result = await response.json().catch(() => null);
      if (response.ok && result?.status === "verifying" && typeof result.confirmation === "string") {
        const query = result.legacy ? "offer" : "confirmation";
        router.push(`/checkout/success?${query}=${encodeURIComponent(result.confirmation)}`);
        return;
      }
      if (response.ok && typeof result?.checkoutUrl === "string") {
        window.location.assign(result.checkoutUrl);
        return;
      }
      const message = checkoutMessages[result?.status] ?? "We couldn’t start checkout. Your details are still here. Please try again.";
      const reference = typeof result?.reference === "string" && /^[0-9a-f-]{36}$/i.test(result.reference) ? result.reference : null;
      setError(reference ? `${message} Reference: ${reference}.` : message);
    } catch {
      setError("We couldn’t connect to checkout. Check your connection and try again.");
    }
    submitting.current = false;
    setBusy(false);
  }

  return (
    <form className="space-y-4" noValidate onSubmit={start} aria-busy={busy}>
      {children}
      {!resume && <>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="checkout-name">Name or company</label>
          <Input autoComplete="name" className="h-11" id="checkout-name" maxLength={180} name="name" required
            aria-invalid={Boolean(fieldErrors.name)} aria-describedby={fieldErrors.name ? "checkout-name-error" : undefined}
            onChange={() => { if (fieldErrors.name) setFieldErrors((current) => ({ ...current, name: undefined })); }} />
          {fieldErrors.name && <p className="text-sm text-destructive" id="checkout-name-error">{fieldErrors.name}</p>}
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium" htmlFor="checkout-email">Email address</label>
          <Input autoComplete="email" className="h-11" id="checkout-email" maxLength={254} name="email" required type="email"
            aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? "checkout-email-error" : undefined}
            onChange={() => { if (fieldErrors.email) setFieldErrors((current) => ({ ...current, email: undefined })); }} />
          {fieldErrors.email && <p className="text-sm text-destructive" id="checkout-email-error">{fieldErrors.email}</p>}
        </div>
      </>}
      {error && <p className="rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-sm text-destructive" role="alert">{error}</p>}
      <Button className="h-12 w-full justify-between px-4" disabled={busy} type="submit">
        {busy ? "Opening Stripe Checkout…" : resume ? "Resume Stripe Checkout" : "Continue to Stripe"}
        {busy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <ArrowRight aria-hidden="true" className="size-4" />}
      </Button>
      <StripeCheckoutNotice />
    </form>
  );
}
