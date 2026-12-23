"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRightLeft, Phone, Radio, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";

type PhoneRow = {
  id: string; businessId: string; e164: string; providerPhoneId: string | null;
  voiceEnabled: boolean; smsEnabled: boolean; status: string;
  voiceWebhookStatus: string | null; reclaimScheduledAt: Date | string | null;
};

export function ManagedClientPhones({ tenantId, initial, voiceEnabled, tenantActive }: {
  tenantId: string; initial: PhoneRow[]; voiceEnabled: boolean; tenantActive: boolean;
}) {
  const router = useRouter();
  const [numbers, setNumbers] = useState(initial);
  const [e164, setE164] = useState("");
  const [sid, setSid] = useState("");
  const [voice, setVoice] = useState(true);
  const [sms, setSms] = useState(false);
  const [replace, setReplace] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const current = numbers.filter((number) => number.businessId === tenantId && number.status === "active");
  const available = numbers.filter((number) => number.status === "unassigned");
  const routingReady = tenantActive && voiceEnabled && current.some((number) => number.voiceEnabled);
  async function assign(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPending(true); setError(null);
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/phones`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ e164, providerPhoneId: sid, voiceEnabled: voice, smsEnabled: sms, replace }) });
      const result = await response.json().catch(() => null) as { error?: string; data?: PhoneRow } | null;
      if (!response.ok || !result?.data) throw new Error(result?.error ?? "Phone assignment failed.");
      setNumbers((previous) => [result.data!, ...previous.filter((row) => row.id !== result.data!.id).map((row) => current.some((old) => old.id === row.id) && replace ? { ...row, status: "unassigned", voiceEnabled: false, smsEnabled: false } : row)]);
      setE164(""); setSid(""); setReplace(false); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Phone assignment failed."); }
    finally { setPending(false); }
  }
  async function unassign(number: PhoneRow) {
    setPending(true); setError(null);
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/phones`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneNumberId: number.id }) });
      const result = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(result?.error ?? "Phone unassignment failed.");
      setNumbers((previous) => previous.map((row) => row.id === number.id ? { ...row, status: "unassigned", voiceEnabled: false, smsEnabled: false } : row)); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Phone unassignment failed."); }
    finally { setPending(false); }
  }
  async function setCapability(number: PhoneRow, capability: "voiceEnabled" | "smsEnabled") {
    setPending(true); setError(null);
    const next = { voiceEnabled: number.voiceEnabled, smsEnabled: number.smsEnabled, [capability]: !number[capability] };
    try {
      const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/phones`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneNumberId: number.id, ...next }) });
      const result = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(result?.error ?? "Phone capability could not be saved.");
      setNumbers((previous) => previous.map((row) => row.id === number.id ? { ...row, ...next } : row)); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Phone capability could not be saved."); }
    finally { setPending(false); }
  }
  function choose(number: PhoneRow) { setE164(number.e164); setSid(number.providerPhoneId ?? ""); }

  return <Surface className="p-5 sm:p-6">
    <div className="flex items-start gap-3"><Phone className="mt-1 size-5 text-muted-foreground" /><div><h2 className="type-section-title">Phone number</h2><p className="mt-1 text-sm text-muted-foreground">Connect a number you already own in Twilio. This doesn’t buy or release numbers.</p></div></div>
    <div className="mt-4 space-y-2">
      {current.length === 0 && <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">No phone number yet.</p>}
      {current.map((number) => <div className="flex flex-col gap-3 rounded-xl border border-border p-4 sm:flex-row sm:items-center sm:justify-between" key={number.id}>
        <div><p className="font-medium">{number.e164}</p><p className="mt-1 flex items-center gap-1.5 text-sm"><Radio aria-hidden="true" className="size-4" />{routingReady && number.voiceEnabled ? "Ready to take calls" : "Not taking calls yet"}</p><p className="mt-1 text-sm break-all text-muted-foreground">Twilio ID: {number.providerPhoneId ?? "unknown"}</p><div className="mt-3 flex flex-wrap gap-2"><Button disabled={pending} onClick={() => void setCapability(number, "voiceEnabled")} type="button" variant={number.voiceEnabled ? "secondary" : "outline"}>Calls {number.voiceEnabled ? "on" : "off"}</Button><Button disabled={pending} onClick={() => void setCapability(number, "smsEnabled")} type="button" variant={number.smsEnabled ? "secondary" : "outline"}>Texts {number.smsEnabled ? "on" : "off"}</Button></div></div>
        <Button disabled={pending} onClick={() => void unassign(number)} type="button" variant="outline"><Trash2 className="size-4" /> Unassign</Button>
      </div>)}
      {available.length > 0 && <div className="rounded-xl border border-border p-4"><p className="text-sm font-medium">Numbers not in use</p><div className="mt-2 flex flex-wrap gap-2">{available.map((number) => <Button className="font-mono" key={number.id} onClick={() => choose(number)} type="button" variant="outline">{number.e164}<ArrowRightLeft className="size-3" /></Button>)}</div></div>}
    </div>
    <form className="mt-5 grid gap-3" onSubmit={(event) => void assign(event)}>
      <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-sm">Phone number, with country code<input autoComplete="off" className="h-10 rounded-xl border border-input bg-background px-3 font-mono" onChange={(event) => setE164(event.target.value)} placeholder="+14155550123" required value={e164} /></label><label className="grid gap-1 text-sm">Twilio ID (starts with PN)<input autoComplete="off" className="h-10 rounded-xl border border-input bg-background px-3 font-mono" onChange={(event) => setSid(event.target.value.toUpperCase())} placeholder="PN…" required value={sid} /></label></div>
      <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-2"><input checked={voice} onChange={(event) => setVoice(event.target.checked)} type="checkbox" />Answer calls</label><label className="flex items-center gap-2"><input checked={sms} onChange={(event) => setSms(event.target.checked)} type="checkbox" />Send and receive texts</label></div>
      {current.length > 0 && <label className="flex items-center gap-2 text-sm"><input checked={replace} onChange={(event) => setReplace(event.target.checked)} type="checkbox" />Replace the current number. The old one stays in your Twilio account.</label>}
      <div><Button disabled={pending || (current.length > 0 && !replace)} type="submit">{current.length > 0 ? "Replace phone number" : "Assign phone number"}</Button></div>
    </form>
    {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
  </Surface>;
}
