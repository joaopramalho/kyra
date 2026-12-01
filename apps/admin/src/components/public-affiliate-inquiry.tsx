"use client";

import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { surfaceClassName } from "@/components/ui/surface";
import { initialUsageDraft, pricingJson, PricingUsageFields, ReferralContactFields, referralDetails, usageFromDraft } from "@/components/commercial-referral-fields";

export function PublicAffiliateInquiry({ endpoint }: { endpoint: string }) {
  const { t } = useTranslation("affiliate");
  const [draft, setDraft] = useState(initialUsageDraft);
  const [status, setStatus] = useState<"ready" | "sending" | "submitted" | "error">("ready");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("sending");
    try {
      await pricingJson(endpoint, "POST", { details: referralDetails(event.currentTarget), usage: usageFromDraft(draft) });
      setStatus("submitted");
    } catch { setStatus("error"); }
  }

  return <section className={`${surfaceClassName} max-w-2xl space-y-4 p-5 sm:p-7`}>
    <h2 className="text-xl font-semibold">{t("pricing.inquiry.title")}</h2>
    {status === "submitted" ? <p role="status" className="text-sm">{t("pricing.received")}</p> : <>
      <p className="text-sm text-muted-foreground">{t("pricing.inquiry.description")}</p>
      <form className="space-y-4" onSubmit={submit}>
        <ReferralContactFields />
        <PricingUsageFields compact draft={draft} setDraft={setDraft} />
        <Button type="submit" disabled={status === "sending"}>{t(status === "sending" ? "pricing.sending" : "pricing.inquiry.submit")}</Button>
        {status === "error" && <p role="alert" className="text-sm text-destructive">{t("pricing.submitError")}</p>}
      </form>
    </>}
  </section>;
}
