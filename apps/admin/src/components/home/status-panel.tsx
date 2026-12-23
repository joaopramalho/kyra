"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { VoiceRing } from "@/components/voice/voice-ring";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";

export type PhoneState = { number: string | null; state: "on" | "off" | "no_number" | "limit_reached" };

const link = "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-white";

/**
 * The receptionist herself: a closed ring while ready, an open wave while a
 * caller is on the line, unlit when calls are not being answered.
 */
export function StatusPanel({ phone, liveCalls, lastCallAt, failed, calls, booked, days, actions }: {
  phone: PhoneState; liveCalls: number; lastCallAt: string | null; failed: number; calls: number; booked: number; days: number; actions?: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const on = phone.state === "on";
  const live = on && liveCalls > 0;
  return (
    <section className="voice-stage grid overflow-hidden rounded-2xl md:grid-cols-[minmax(0,1fr)_minmax(16rem,24rem)]">
      <div className="flex min-w-0 flex-col p-5 sm:p-8 md:pe-0">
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
        {actions ? <div className="mt-4">{actions}</div> : null}
        <p className="mt-auto flex flex-wrap items-center gap-x-6 gap-y-2 pt-6 text-[15px] max-md:hidden">
          <Outcomes booked={booked} failed={failed} />
        </p>
      </div>
      <div className="flex items-center gap-5 px-5 pb-5 md:p-6 md:ps-0">
        <VoiceRing className="h-40 w-40 shrink-0 md:h-72 md:w-full" state={!on ? "off" : live ? "live" : "idle"}>
          {live ? null : <>
            <Link aria-label={t("home.status.calls", { count: calls })} className={`${link} font-heading text-4xl leading-none font-semibold tracking-[-0.04em] tabular-nums md:text-6xl`} href="/calls">{calls.toLocaleString(i18n.language)}</Link>
            <span className="mt-1 max-w-20 text-xs leading-4 text-stage-muted md:mt-2 md:max-w-28 md:text-sm md:leading-5">{t("home.status.ring", { count: calls, days })}</span>
          </>}
        </VoiceRing>
        <p className="flex min-w-0 flex-col items-start gap-3 text-[15px] md:hidden"><Outcomes booked={booked} failed={failed} /></p>
      </div>
    </section>
  );
}

function Outcomes({ booked, failed }: { booked: number; failed: number }) {
  const { t } = useTranslation("dashboard");
  return <>
    <Link className={`${link} font-medium underline decoration-electric decoration-2 underline-offset-[6px] hover:decoration-white`} href="/?view=impact">{t("home.status.booked", { count: booked })}</Link>
    {failed > 0 ? <Link className={`${link} text-stage-muted underline decoration-white/25 underline-offset-[6px] hover:text-white hover:decoration-white`} href="/?view=health">{t("home.status.failed", { count: failed })}</Link> : null}
  </>;
}
