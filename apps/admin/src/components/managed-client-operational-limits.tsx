"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { ManagedOperationalLimits, UsageStatus } from "@lobbystack/domain";

import { UsageBar } from "@/components/operator/client-status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { requestJson } from "@/lib/request-json";

const text = (value: number | null) => value?.toString() ?? "";

export function ManagedClientOperationalLimits({ initial, usage }: { initial: ManagedOperationalLimits; usage: UsageStatus }) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const [minutes, setMinutes] = useState(text(initial.voiceMinutesLimit));
  const [calls, setCalls] = useState(text(initial.voiceCallCountLimit));
  const [concurrent, setConcurrent] = useState(text(initial.maxConcurrentCalls));
  const [noMinutes, setNoMinutes] = useState(initial.unlimitedVoiceMinutes);
  const [noCalls, setNoCalls] = useState(initial.unlimitedVoiceCalls);
  const [threshold, setThreshold] = useState(String(initial.warningThresholdPercent));
  const [behavior, setBehavior] = useState(initial.limitBehavior);
  const [pending, setPending] = useState(false);
  const number = new Intl.NumberFormat(i18n.language);
  const limit = (value: string, unlimited: boolean) => unlimited || !value.trim() ? null : Number(value);

  async function save(event: FormEvent) {
    event.preventDefault(); setPending(true);
    try {
      await requestJson(`/api/internal/superadmin/clients/${initial.tenantId}/limits`, { method: "PUT", body: JSON.stringify({
        voiceMinutesLimit: limit(minutes, noMinutes), voiceCallCountLimit: limit(calls, noCalls), maxConcurrentCalls: limit(concurrent, false),
        unlimitedVoiceMinutes: noMinutes, unlimitedVoiceCalls: noCalls, warningThresholdPercent: Number(threshold), limitBehavior: behavior,
      }) });
      toast.success(t("limits.saved")); router.refresh();
    } catch (error) { toast.error(typeof error === "object" && error !== null && "status" in error && error.status === 400 ? t("limits.invalid") : t("common.failed")); }
    finally { setPending(false); }
  }

  const minutesUsed = Math.floor(usage.voiceSecondsUsed / 60);
  const used = (value: number, cap: number | null) => cap === null ? t("board.noLimit", { used: number.format(value) }) : t("board.minutesOf", { used: number.format(value), limit: number.format(cap) });
  return (
    <section className="flex flex-col gap-3">
      <div><h2 className="type-section-title">{t("limits.title")}</h2><p className="mt-1 text-sm text-muted-foreground">{t("limits.description")}</p></div>
      <Surface className="divide-y">
        <div className="px-5 py-4 text-sm">
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {([["usedMinutes", minutesUsed, initial.voiceMinutesLimit], ["usedCalls", usage.voiceCallsUsed, initial.voiceCallCountLimit]] as const).map(([key, value, cap]) => (
              <div className="flex flex-col gap-1.5" key={key}><dt className="text-muted-foreground">{t(`limits.${key}`)}</dt><dd className="flex flex-col gap-2 font-medium tabular-nums">{used(value, cap)}<UsageBar label={t(`limits.${key}`)} limit={cap} used={value} warningPercent={initial.warningThresholdPercent} /></dd></div>
            ))}
          </dl>
          <p className="mt-3 text-muted-foreground">{t("limits.alsoUsed", { texts: number.format(usage.alertSmsSegmentsUsed), outbound: number.format(usage.outboundCallAttemptsUsed), tokens: number.format(usage.chatAiTokensUsed) })}</p>
        </div>
        <form className="flex flex-col gap-5 px-5 py-5" onSubmit={(event) => void save(event)}>
          <div className="grid grid-cols-1 items-start gap-5 sm:grid-cols-2">
            <Capped label={t("limits.minutes")} onChange={setMinutes} onUnlimited={setNoMinutes} unlimited={noMinutes} unlimitedLabel={t("limits.unlimited")} value={minutes} />
            <Capped label={t("limits.calls")} onChange={setCalls} onUnlimited={setNoCalls} unlimited={noCalls} unlimitedLabel={t("limits.unlimited")} value={calls} />
            <label className="flex flex-col gap-2 text-sm font-medium">{t("limits.concurrent")}<Input max={1000} min={1} onChange={(event) => setConcurrent(event.target.value)} type="number" value={concurrent} /><span className="font-normal text-muted-foreground">{t("limits.concurrentHint")}</span></label>
            <label className="flex flex-col gap-2 text-sm font-medium">{t("limits.threshold")}<Input max={100} min={1} onChange={(event) => setThreshold(event.target.value)} required type="number" value={threshold} /></label>
            <label className="flex flex-col gap-2 text-sm font-medium sm:col-span-2">{t("limits.behavior")}
              <NativeSelect className="w-full" onChange={(event) => setBehavior(event.target.value as typeof behavior)} value={behavior}><NativeSelectOption value="warn_only">{t("limits.warn")}</NativeSelectOption><NativeSelectOption value="block_new_calls">{t("limits.block")}</NativeSelectOption></NativeSelect>
            </label>
          </div>
          <Button className="w-fit" loading={pending} loadingLabel={t("common.saving")} type="submit">{t("limits.save")}</Button>
        </form>
      </Surface>
    </section>
  );
}

function Capped({ label, value, onChange, unlimited, unlimitedLabel, onUnlimited }: { label: string; value: string; onChange: (value: string) => void; unlimited: boolean; unlimitedLabel: string; onUnlimited: (value: boolean) => void }) {
  return (
    <div className="flex flex-col gap-2 text-sm font-medium">
      <label className="flex flex-col gap-2">{label}<Input disabled={unlimited} max={10_000_000} min={0} required={!unlimited} onChange={(event) => onChange(event.target.value)} step={1} type="number" value={unlimited ? "" : value} /></label>
      <label className="flex min-h-6 w-fit items-center gap-2 font-normal text-muted-foreground"><Checkbox aria-label={`${label}: ${unlimitedLabel}`} checked={unlimited} onCheckedChange={(checked) => onUnlimited(checked === true)} />{unlimitedLabel}</label>
    </div>
  );
}
