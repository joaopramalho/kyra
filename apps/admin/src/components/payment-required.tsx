"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button, buttonVariants } from "@/components/ui/button";
import { requestJson } from "@/lib/request-json";

const REFRESH_MS = 5_000;

export function PaymentRequired({ businessName, reason, checkoutUrl }: { businessName: string; reason: "payment_failed" | "canceled"; checkoutUrl: string | null }) {
  const { t } = useTranslation("onboarding");
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // The server sends an unlocked account to its dashboard.
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);

  async function openPortal() {
    setPending(true); setFailed(false);
    try { window.location.assign((await requestJson<{ url: string }>("/api/billing/commercial/portal", { method: "POST" })).url); }
    catch { setFailed(true); setPending(false); }
  }

  return <>
    <h1 className="type-page-title">{t("paymentRequired.title", { business: businessName })}</h1>
    <p className="mt-3 leading-7 text-muted-foreground">{t(`paymentRequired.${reason}`)}</p>
    <p className="mt-3 leading-7 text-muted-foreground">{t("paymentRequired.leads")}</p>
    <div className="mt-6">
      {reason === "payment_failed"
        ? <Button loading={pending} loadingLabel={t("paymentRequired.opening")} onClick={() => void openPortal()} type="button">{t("paymentRequired.pay")}</Button>
        : checkoutUrl ? <a className={buttonVariants()} href={checkoutUrl}>{t("paymentRequired.restart")}</a> : <p className="font-medium">{t("paymentRequired.contact")}</p>}
    </div>
    {failed ? <p className="mt-3 text-sm text-destructive" role="alert">{t("paymentRequired.failed")}</p> : null}
    <p className="mt-6 text-sm text-muted-foreground">{t("paymentRequired.waiting")}</p>
  </>;
}
