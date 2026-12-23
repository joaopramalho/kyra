"use client";

import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { VoiceRing } from "@/components/voice/voice-ring";
import { Button } from "@/components/ui/button";
import { requestJson } from "@/lib/request-json";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";

export type PhoneState = { number: string | null; state: "on" | "off" | "no_number" | "limit_reached"; limitRequested?: boolean };

const link = "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-white";

/**
 * The receptionist herself: a closed ring while ready, an open wave while a
 * caller is on the line, unlit when calls are not being answered.
 */
export function StatusPanel({ businessId, phone, liveCalls, lastCallAt, failed, calls, booked, days, actions }: {
  businessId: string; phone: PhoneState; liveCalls: number; lastCallAt: string | null; failed: number; calls: number; booked: number; days: number; actions?: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const on = phone.state === "on";
  const live = on && liveCalls > 0;
  return (
    <section className="voice-stage grid overflow-hidden rounded-2xl md:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)]">
      <div className="flex min-w-0 flex-col p-5 sm:px-8 sm:py-7 md:pe-0">
        <h1 className="flex items-center gap-2.5 text-[15px] font-medium sm:text-base">
          {on ? null : <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-warning-bright" />}
          {t(`home.status.${phone.state}.title`)}
        </h1>
        {phone.number
          ? <p className="mt-2 font-heading text-[clamp(2.125rem,9.5vw,3.75rem)] leading-none font-semibold tracking-[-0.045em] whitespace-nowrap tabular-nums">{formatPhoneNumberDisplay(phone.number, i18n.language)}</p>
          : null}
        <p aria-live="polite" className="mt-4 max-w-prose text-[15px] leading-6 text-stage-muted">
          {!on ? t(`home.status.${phone.state}.help`)
            : live ? <strong className="font-medium text-stage-foreground">{t("home.status.live", { count: liveCalls })}</strong>
            : lastCallAt ? t("home.status.lastCall", { time: formatRelativeTime(lastCallAt, i18n.language) })
            : t("home.status.noCalls")}
        </p>
        {phone.state === "limit_reached" ? <LimitRequest businessId={businessId} requested={phone.limitRequested === true} /> : null}
        {actions ? <div className="mt-4">{actions}</div> : null}
        <p className="mt-auto flex flex-wrap items-center gap-x-6 gap-y-2 pt-6 text-[15px] max-md:hidden">
          <Outcomes booked={booked} failed={failed} />
        </p>
      </div>
      <div className="flex items-center gap-5 px-5 pb-5 md:p-4 md:ps-0">
        <VoiceRing className="h-40 w-40 shrink-0 md:h-[16.5rem] md:w-full" state={!on ? "off" : live ? "live" : "idle"}>
          <Link aria-label={t("home.status.calls", { count: calls })} className={`${link} font-heading text-4xl leading-none font-semibold tracking-[-0.04em] tabular-nums md:text-6xl`} href="/calls">{calls.toLocaleString(i18n.language)}</Link>
          <span className="mt-1 max-w-20 text-xs leading-4 text-stage-muted md:mt-2 md:max-w-28 md:text-sm md:leading-5">{t("home.status.ring", { count: calls, days })}</span>
        </VoiceRing>
        <p className="flex min-w-0 flex-col items-start gap-3 text-[15px] md:hidden"><Outcomes booked={booked} failed={failed} /></p>
      </div>
    </section>
  );
}

/** Only Lead My Company can raise the limit, so this asks and then says it was asked. */
function LimitRequest({ businessId, requested }: { businessId: string; requested: boolean }) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const ask = useMutation({
    mutationFn: () => requestJson(`/api/calls/limit-request?${new URLSearchParams({ businessId })}`, { method: "POST" }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
  });
  if (requested || ask.isSuccess) return (
    <p className="mt-4 flex max-w-prose items-start gap-2 text-[15px] leading-6" role="status"><Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-electric" />{t("home.status.limit_reached.asked")}</p>
  );
  return (
    <div className="mt-4 flex flex-col items-start gap-2">
      <Button loading={ask.isPending} loadingLabel={t("home.status.limit_reached.asking")} onClick={() => ask.mutate()} size="lg">{t("home.status.limit_reached.ask")}</Button>
      {ask.isError ? <p className="text-sm text-warning-bright" role="alert">{t("home.status.limit_reached.askFailed")}</p> : null}
    </div>
  );
}

function Outcomes({ booked, failed }: { booked: number; failed: number }) {
  const { t } = useTranslation("dashboard");
  return <>
    <Link className={`${link} font-medium underline decoration-electric decoration-2 underline-offset-[6px] hover:decoration-white`} href="/?view=impact">{t("home.status.booked", { count: booked })}</Link>
    {failed > 0 ? <Link className={`${link} text-stage-muted underline decoration-white/25 underline-offset-[6px] hover:text-white hover:decoration-white`} href="/?view=health">{t("home.status.failed", { count: failed })}</Link> : null}
  </>;
}
