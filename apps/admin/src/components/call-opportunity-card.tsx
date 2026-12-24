"use client";

import { useTranslation } from "react-i18next";

import { VoiceBars } from "@/components/voice/voice-bars";
import type { CallResult } from "@/lib/call-outcome";

type Visit = { id: string; startsAt: string; timezone: string; status: string; serviceName: string; staffName: string };

/** What the receptionist wrote down during the call, as on the film's card. */
export function CallOpportunityCard({ result, name, phone, summary, visits }: {
  result: CallResult; name: string; phone: string | null; summary: string | null; visits: Visit[];
}) {
  const { t, i18n } = useTranslation("calls");
  const when = (visit: Visit) => new Intl.DateTimeFormat(i18n.language, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: visit.timezone }).format(new Date(visit.startsAt));
  return (
    <section aria-labelledby="call-card" className="voice-stage relative overflow-hidden rounded-2xl p-5 ps-7 sm:p-7 sm:ps-9">
      <span aria-hidden="true" className="absolute inset-y-6 start-0 w-[3px] rounded-e-sm bg-electric shadow-[0_0_18px_var(--electric)]" />
      <h2 className="flex items-center justify-between gap-4 font-heading text-xl leading-7 font-semibold tracking-[-0.02em]" id="call-card">
        {t(`card.title.${result}`)}
        <VoiceBars className="h-5 text-electric" state={result === "live" ? "live" : "idle"} />
      </h2>
      <dl className="mt-4 divide-y divide-white/12 border-t border-white/12">
        <Field label={t("card.contact")}>
          <span className="ph-mask">{name}</span>
          {phone && phone !== name ? <span className="ph-mask block text-[15px] font-normal text-stage-muted tabular-nums">{phone}</span> : null}
        </Field>
        {summary ? <Field label={t("card.summary")}><span className="ph-mask">{summary}</span></Field> : null}
        {visits.map((visit) => (
          <Field key={visit.id} label={t("card.visit")}>
            <span className={visit.status.startsWith("cancel") ? "line-through decoration-1" : undefined}>{visit.serviceName}</span>
            <span className="block text-[15px] font-normal text-stage-muted">{t("detail.visits.when", { time: when(visit), staff: visit.staffName })}</span>
            <span className="block text-[15px] font-normal text-stage-muted">{t(`detail.visits.status.${visit.status}`, { defaultValue: visit.status })}</span>
          </Field>
        ))}
        <Field label={t("card.status")}><span className="text-electric">{t(`card.next.${result}`)}</span></Field>
      </dl>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="py-3.5 last:pb-0">
      <dt className="text-[13px] leading-5 text-stage-muted">{label}</dt>
      <dd className="mt-0.5 text-[17px] leading-6 font-medium break-words">{children}</dd>
    </div>
  );
}
