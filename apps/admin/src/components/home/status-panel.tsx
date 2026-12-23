"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { cn } from "@/lib/utils";

export type PhoneState = { number: string | null; state: "on" | "off" | "no_number" | "limit_reached" };

/**
 * The painted-van-door panel: is the phone being answered, and on which number.
 * It is the one loud element on the page; keep everything around it quiet.
 */
export function StatusPanel({ phone, liveCalls, lastCallAt, failed, calls, booked, days, actions }: {
  phone: PhoneState; liveCalls: number; lastCallAt: string | null; failed: number; calls: number; booked: number; days: number; actions?: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const on = phone.state === "on";
  return (
    <section className="flex flex-col gap-8 rounded-xl bg-livery p-5 text-livery-foreground sm:p-8 lg:flex-row lg:items-end lg:justify-between">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2.5 text-[15px] font-medium sm:text-base">
          <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", on ? "bg-[#5fd08f]" : "bg-signal")} />
          {t(`home.status.${phone.state}.title`)}
        </h1>
        {phone.number
          ? <p className="mt-2 font-heading text-[clamp(2.5rem,11vw,4.5rem)] leading-none font-semibold whitespace-nowrap tabular-nums">{formatPhoneNumberDisplay(phone.number, i18n.language)}</p>
          : null}
        <p className="mt-3 max-w-prose text-[15px] leading-6 text-livery-muted">
          {!on ? t(`home.status.${phone.state}.help`)
            : liveCalls > 0 ? <strong className="font-semibold text-signal">{t("home.status.live", { count: liveCalls })}</strong>
            : lastCallAt ? t("home.status.lastCall", { time: formatRelativeTime(lastCallAt, i18n.language) })
            : t("home.status.noCalls")}
        </p>
        {actions ? <div className="mt-4">{actions}</div> : null}
      </div>
      <div className="shrink-0 border-t border-white/20 pt-5 lg:border-t-0 lg:pt-0 lg:text-end">
        <p className="text-sm text-livery-muted">{t("home.live.days", { count: days })}</p>
        <p className="mt-1 text-lg leading-7">
          <Link className="rounded-sm underline decoration-white/40 underline-offset-4 outline-none hover:decoration-white focus-visible:ring-2 focus-visible:ring-white" href="/calls">{t("home.status.calls", { count: calls })}</Link>
          <br />
          <Link className="rounded-sm underline decoration-white/40 underline-offset-4 outline-none hover:decoration-white focus-visible:ring-2 focus-visible:ring-white" href="/?view=impact">{t("home.status.booked", { count: booked })}</Link>
        </p>
        {failed > 0 ? <Button className="mt-3 border-white/40 bg-transparent text-white hover:bg-white/10 hover:text-white" nativeButton={false} render={<Link href="/?view=health" />} size="sm" variant="outline">{t("home.status.failed", { count: failed })}</Button> : null}
      </div>
    </section>
  );
}
