"use client";

import { useState } from "react";
import type { ManagedOperationalLimits, UsageStatus } from "@lobbystack/domain";
import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";

export function ManagedClientOperationalLimits({ initial, usage }: { initial: ManagedOperationalLimits; usage: UsageStatus }) {
  const [minutes, setMinutes] = useState(initial.voiceMinutesLimit?.toString() ?? "");
  const [calls, setCalls] = useState(initial.voiceCallCountLimit?.toString() ?? "");
  const [concurrentCalls, setConcurrentCalls] = useState(initial.maxConcurrentCalls?.toString() ?? "");
  const [unlimitedMinutes, setUnlimitedMinutes] = useState(initial.unlimitedVoiceMinutes);
  const [unlimitedCalls, setUnlimitedCalls] = useState(initial.unlimitedVoiceCalls);
  const [threshold, setThreshold] = useState(String(initial.warningThresholdPercent));
  const [behavior, setBehavior] = useState(initial.limitBehavior);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function parsedLimit(value: string): number | null { return value.trim() === "" ? null : Number(value); }
  async function save() {
    setPending(true); setError(null); setSaved(false);
    const settings = {
      voiceMinutesLimit: unlimitedMinutes ? null : parsedLimit(minutes),
      voiceCallCountLimit: unlimitedCalls ? null : parsedLimit(calls),
      maxConcurrentCalls: parsedLimit(concurrentCalls),
      unlimitedVoiceMinutes: unlimitedMinutes,
      unlimitedVoiceCalls: unlimitedCalls,
      warningThresholdPercent: Number(threshold),
      limitBehavior: behavior,
    };
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${initial.tenantId}/limits`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) });
      const result = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(result?.error ?? "Operational limits could not be saved.");
      setSaved(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Operational limits could not be saved."); }
    finally { setPending(false); }
  }
  function usageLabel(used: number, limit: number | null, unit: string, unlimited: boolean) {
    if (unlimited) return `${used.toLocaleString()} ${unit} used · unlimited`;
    if (limit === null) return `${used.toLocaleString()} ${unit} used · no customer-specific limit`;
    return `${used.toLocaleString()} / ${limit.toLocaleString()} ${unit}`;
  }
  const voiceMinutesUsed = Math.floor(usage.voiceSecondsUsed / 60);
  const voiceMinutesWarning = !initial.unlimitedVoiceMinutes && initial.voiceMinutesLimit !== null && voiceMinutesUsed >= initial.voiceMinutesLimit * initial.warningThresholdPercent / 100;
  const callsWarning = !initial.unlimitedVoiceCalls && initial.voiceCallCountLimit !== null && usage.voiceCallsUsed >= initial.voiceCallCountLimit * initial.warningThresholdPercent / 100;
  return <Surface className="p-5 sm:p-6">
    <div><h2 className="text-lg font-semibold">Operational usage limits</h2><p className="mt-1 text-sm text-muted-foreground">Customer limits are separate from commercial pricing. Tenants without an override continue using their existing allowance.</p></div>
    <div className="mt-4 grid gap-3 rounded-lg border border-border p-4 text-sm sm:grid-cols-2"><p><span className="text-muted-foreground">Current month voice:</span> {usageLabel(voiceMinutesUsed, initial.voiceMinutesLimit, "minutes", initial.unlimitedVoiceMinutes)}</p><p><span className="text-muted-foreground">Current month calls:</span> {usageLabel(usage.voiceCallsUsed, initial.voiceCallCountLimit, "calls", initial.unlimitedVoiceCalls)}</p><p><span className="text-muted-foreground">Metered voice:</span> {Math.round(usage.voiceSecondsUsed).toLocaleString()} seconds</p><p><span className="text-muted-foreground">Other recorded usage:</span> {usage.alertSmsSegmentsUsed.toLocaleString()} SMS segments · {usage.outboundCallAttemptsUsed.toLocaleString()} outbound attempts · {usage.chatAiTokensUsed.toLocaleString()} AI tokens</p></div>
    {(voiceMinutesWarning || callsWarning) && <p className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" role="status">Usage has reached the configured {initial.warningThresholdPercent}% warning threshold{voiceMinutesWarning && callsWarning ? " for voice minutes and calls" : voiceMinutesWarning ? " for voice minutes" : " for calls"}. This warning does not interrupt active service.</p>}
    <div className="mt-5 grid gap-4 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">Monthly voice minutes<input className="h-10 rounded-md border border-input bg-background px-3" disabled={unlimitedMinutes} min="0" onChange={(event) => setMinutes(event.target.value)} type="number" value={minutes} /><span className="flex items-center gap-2 text-xs text-muted-foreground"><input checked={unlimitedMinutes} onChange={(event) => setUnlimitedMinutes(event.target.checked)} type="checkbox" />Explicitly unlimited</span></label>
      <label className="grid gap-1 text-sm">Monthly call allowance<input className="h-10 rounded-md border border-input bg-background px-3" disabled={unlimitedCalls} min="0" onChange={(event) => setCalls(event.target.value)} type="number" value={calls} /><span className="flex items-center gap-2 text-xs text-muted-foreground"><input checked={unlimitedCalls} onChange={(event) => setUnlimitedCalls(event.target.checked)} type="checkbox" />Explicitly unlimited</span></label>
      <label className="grid gap-1 text-sm">Concurrent call limit<input className="h-10 rounded-md border border-input bg-background px-3" min="1" onChange={(event) => setConcurrentCalls(event.target.value)} type="number" value={concurrentCalls} /><span className="text-xs text-muted-foreground">Leave blank for no customer-specific cap.</span></label>
      <label className="grid gap-1 text-sm">Warning threshold (%)<input className="h-10 rounded-md border border-input bg-background px-3" max="100" min="1" onChange={(event) => setThreshold(event.target.value)} type="number" value={threshold} /></label>
      <label className="grid gap-1 text-sm">When allowance is reached<select className="h-10 rounded-md border border-input bg-background px-3" onChange={(event) => setBehavior(event.target.value as typeof behavior)} value={behavior}><option value="warn_only">Warn only; continue service</option><option value="block_new_calls">Block new calls; allow active calls to finish</option></select></label>
    </div>
    <p className="mt-4 text-xs text-muted-foreground">Call count, monthly voice allowance, and concurrent-call limits are enforced server-side when calls start. A reached limit blocks new calls only when the policy is set to block; active calls are allowed to finish.</p>
    {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}{saved && <p className="mt-3 text-sm text-emerald-700 dark:text-emerald-400" role="status">Operational limits saved.</p>}
    <div className="mt-4"><Button disabled={pending} onClick={() => void save()} type="button">Save operational limits</Button></div>
  </Surface>;
}
