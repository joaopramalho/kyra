"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Send } from "lucide-react";
import { toast } from "sonner";
import type { TenantBillingView } from "@lobbystack/domain";

import { LocalTime } from "@/components/operator/local-time";
import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Surface } from "@/components/ui/surface";
import { requestJson } from "@/lib/request-json";

type Terms = { name: string; email: string; setupAmountCents: number; monthlyAmountCents: number };
const REFRESH_MS = 5_000;

const sendCheckout = (tenantId: string, terms: Terms) => requestJson(`/api/internal/superadmin/clients/${tenantId}/billing`, { method: "POST", body: JSON.stringify(terms) });

function CheckoutForm({ initial, onSend, action, onCancel }: { initial?: Partial<Terms>; onSend: (terms: Terms) => Promise<void>; action: string; onCancel?: () => void }) {
  const { t } = useTranslation("internal");
  const [pending, setPending] = useState(false);
  const dollars = (cents?: number) => cents === undefined ? "" : String(cents / 100);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const cents = (name: string) => Math.round(Number(text(name)) * 100);
    setPending(true);
    try { await onSend({ name: text("name"), email: text("email"), setupAmountCents: cents("setup"), monthlyAmountCents: cents("monthly") }); }
    catch (error) { toast.error(error instanceof Error ? error.message : t("common.failed")); }
    finally { setPending(false); }
  }
  const field = (name: string, input: ReactNode) => <label className="flex flex-col gap-2 text-sm font-medium" key={name}>{t(`billing.${name}`)}{input}</label>;
  return (
    <form className="flex flex-col gap-5" onSubmit={(event) => void submit(event)}>
      <div className="grid gap-4 sm:grid-cols-2">
        {field("name", <Input autoComplete="off" defaultValue={initial?.name} maxLength={160} minLength={2} name="name" required />)}
        {field("email", <Input autoComplete="off" defaultValue={initial?.email} maxLength={320} name="email" required type="email" />)}
        {field("setup", <Input defaultValue={dollars(initial?.setupAmountCents)} inputMode="decimal" max={100_000} min={0} name="setup" required step="0.01" type="number" />)}
        {field("monthly", <Input defaultValue={dollars(initial?.monthlyAmountCents)} inputMode="decimal" max={100_000} min={0.5} name="monthly" required step="0.01" type="number" />)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button loading={pending} loadingLabel={t("billing.sending")} type="submit"><Send data-icon="inline-start" />{action}</Button>
        {onCancel ? <Button disabled={pending} onClick={onCancel} type="button" variant="ghost">{t("common.cancel")}</Button> : null}
      </div>
    </form>
  );
}

/** Creates a client from four fields and sends them the payment link. The rest is filled in later. */
export function QuickCheckout() {
  const { t } = useTranslation("internal");
  const router = useRouter();
  // One key per visit: pressing again after a failure finds the client already created.
  const [key] = useState(() => crypto.randomUUID());
  async function send(terms: Terms) {
    const { tenantId } = await requestJson<{ tenantId: string }>("/api/internal/superadmin/clients", { method: "POST", headers: { "idempotency-key": key }, body: JSON.stringify({ checkout: { name: terms.name, email: terms.email } }) });
    try { await sendCheckout(tenantId, terms); toast.success(t("billing.sent", { email: terms.email })); }
    // The client exists by now, and its page has the same form to try again.
    catch (error) { toast.error(error instanceof Error ? error.message : t("common.failed")); }
    router.push(`/internal/clients/${tenantId}?tab=setup`);
  }
  return (
    <Surface className="flex flex-col gap-5 p-5">
      <div><h2 className="type-section-title">{t("billing.quickTitle")}</h2><p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("billing.quickDescription")}</p></div>
      <CheckoutForm action={t("billing.send")} onSend={send} />
    </Surface>
  );
}

export function ClientBilling({ tenantId, billing, defaults }: { tenantId: string; billing: TenantBillingView | null; defaults: { name: string; email: string } }) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const waiting = Boolean(billing?.paymentLinkUrl);
  const watching = waiting || billing?.status === "suspended";
  // Stripe tells the server; the page only has to look again.
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [watching, router]);

  const terms: Partial<Terms> = billing ? { name: billing.recipientName, email: billing.recipientEmail, setupAmountCents: billing.setupAmountCents, monthlyAmountCents: billing.monthlyAmountCents } : defaults;
  async function send(next: Terms) {
    await sendCheckout(tenantId, next);
    toast.success(t("billing.sent", { email: next.email }));
    setEditing(false);
    router.refresh();
  }
  async function resend() {
    setPending(true);
    try { await send(terms as Terms); }
    catch (error) { toast.error(error instanceof Error ? error.message : t("common.failed")); router.refresh(); }
    finally { setPending(false); }
  }
  const money = (cents: number) => new Intl.NumberFormat(i18n.language, { style: "currency", currency: "USD" }).format(cents / 100);
  const canSend = !billing || billing.status === "pending" || billing.suspendedReason === "canceled";
  const state = !billing ? "none" : billing.status === "suspended" ? billing.suspendedReason === "canceled" ? "canceled" : "payment_failed" : billing.status;
  const tone = state === "active" ? "success" as const : state === "pending" ? "attention" as const : state === "none" ? "quiet" as const : "danger" as const;
  const at = state === "active" ? billing?.activatedAt : state === "pending" ? billing?.checkoutSentAt : billing?.suspendedAt;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="type-section-title">{t("billing.title")}</h2>
      <Surface className="flex flex-col gap-5 p-5">
        <div className="flex flex-col gap-2" role="status">
          <div className="flex flex-wrap items-center gap-2"><StatusPill tone={tone}>{t(`billing.state.${state}`)}</StatusPill>{at ? <span className="text-sm text-muted-foreground"><LocalTime format="relative" value={at} /></span> : null}</div>
          <p className="max-w-prose text-sm leading-6 text-muted-foreground">{t(`billing.help.${state}`)}</p>
          {billing ? <p className="text-sm">{t("billing.terms", { setup: money(billing.setupAmountCents), monthly: money(billing.monthlyAmountCents), email: billing.recipientEmail })}</p> : null}
        </div>
        {!canSend ? null : waiting && !editing ? (
          <div className="flex flex-wrap gap-2">
            <Button loading={pending} loadingLabel={t("billing.sending")} onClick={() => void resend()} size="sm" type="button" variant="outline">{t("billing.resend")}</Button>
            <Button disabled={pending} onClick={() => void navigator.clipboard.writeText(billing!.paymentLinkUrl!).then(() => toast.success(t("billing.copied")), () => toast.error(t("common.failed")))} size="sm" type="button" variant="outline">{t("billing.copy")}</Button>
            <Button disabled={pending} onClick={() => setEditing(true)} size="sm" type="button" variant="ghost">{t("billing.change")}</Button>
          </div>
        ) : <CheckoutForm action={t(waiting ? "billing.replace" : "billing.send")} initial={terms} onSend={send} {...(waiting ? { onCancel: () => setEditing(false) } : {})} />}
      </Surface>
    </section>
  );
}
