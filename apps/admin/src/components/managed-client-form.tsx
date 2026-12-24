"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { SuperAdminClientDraft } from "@lobbystack/contracts";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { Textarea } from "@/components/ui/textarea";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const timezones = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"];
const emptyDraft: SuperAdminClientDraft = {
  name: "", slug: "", timezone: "America/New_York", businessType: "HVAC", ownerEmail: "", hours: [],
  settings: { ownerEmail: "", fromEmail: "", physicalAddress: "", serviceAreaZips: [], serviceAreaCities: [], services: [], emergencyKeywords: [], emergencyText: "", priceInformation: "", tone: "professional", confidenceThreshold: 0.8, tools: ["availability", "book", "handoff"], followups: { enabled: false, maxTouches: 0, delaysHours: [], dailyCap: 0 } },
};
type ServiceRow = { name: string; slug: string; minutes: string; aliases: string };
type FaqRow = { question: string; answer: string };
type HoursRow = { open: boolean; opens: string; closes: string };
const emptyService: ServiceRow = { name: "", slug: "", minutes: "60", aliases: "" };
/** Midnight at closing is stored as 1440 and shown by time inputs as 00:00. */
const clock = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const slugify = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 120);
const csv = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);

export function ManagedClientForm({ initial, tenantId, revision }: { initial?: SuperAdminClientDraft; tenantId?: string; revision?: number }) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial ?? emptyDraft);
  const [services, setServices] = useState<ServiceRow[]>(initial?.settings.services.length ? initial.settings.services.map((s) => ({ name: s.name, slug: s.slug, minutes: String(s.durationMinutes), aliases: s.aliases.join(", ") })) : [emptyService]);
  const [faqs, setFaqs] = useState<FaqRow[]>((initial?.settings.faqs ?? []).map((f) => ({ question: f.question, answer: f.answer })));
  const [hours, setHours] = useState<HoursRow[]>(() => weekdays.map((_, day) => {
    const saved = initial?.hours.find((row) => row.dayOfWeek === day);
    if (saved) return { open: true, opens: clock(saved.openMinutes), closes: clock(saved.closeMinutes) };
    return { open: !initial && day > 0 && day < 6, opens: "08:00", closes: "17:00" };
  }));
  // Kept as typed text so commas survive while the operator is still typing.
  const [escalationKeywords, setEscalationKeywords] = useState(initial?.settings.escalation?.keywords.join(", ") ?? "");
  const [escalationReply, setEscalationReply] = useState(initial?.settings.escalation?.replyText ?? "A member of our team will follow up with you shortly.");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = useRef(crypto.randomUUID());
  const inviteKey = useRef(crypto.randomUUID());
  const patchService = (index: number, patch: Partial<ServiceRow>) => setServices((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const patchFaq = (index: number, patch: Partial<FaqRow>) => setFaqs((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const patchHours = (index: number, patch: Partial<HoursRow>) => setHours((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const field = (name: keyof SuperAdminClientDraft) => (event: React.ChangeEvent<HTMLInputElement>) => setDraft((current) => ({ ...current, [name]: event.target.value }));
  const setting = (name: keyof SuperAdminClientDraft["settings"]) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft((current) => ({ ...current, settings: { ...current.settings, [name]: event.target.value } }));
  function completeDraft(): SuperAdminClientDraft {
    const time = (value: string) => { const [hour, minute] = value.split(":").map(Number); return hour! * 60 + minute!; };
    return { ...draft, ownerEmail: draft.ownerEmail.toLowerCase(), hours: hours.flatMap((row, dayOfWeek) => row.open ? [{ dayOfWeek, openMinutes: time(row.opens), closeMinutes: time(row.closes) || 1440 }] : []), settings: { ...draft.settings, ownerEmail: draft.ownerEmail.toLowerCase(), serviceAreaZips: csv(String(draft.settings.serviceAreaZips)), serviceAreaCities: csv(String(draft.settings.serviceAreaCities)), emergencyKeywords: csv(String(draft.settings.emergencyKeywords)), services: services.filter((row) => row.name.trim()).map((row) => ({ name: row.name.trim(), slug: row.slug || slugify(row.name), durationMinutes: Number(row.minutes), aliases: csv(row.aliases) })), faqs: faqs.filter((row) => row.question.trim() && row.answer.trim()).map((row) => ({ question: row.question.trim(), answer: row.answer.trim() })), escalation: csv(escalationKeywords).length ? { keywords: csv(escalationKeywords), replyText: escalationReply.trim() } : undefined } };
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(null); setNotice(null);
    try {
      const payload = completeDraft();
      const url = tenantId ? `/api/internal/superadmin/clients/${tenantId}/draft` : "/api/internal/superadmin/clients";
      const response = await fetch(url, { method: tenantId ? "PUT" : "POST", headers: { "content-type": "application/json", ...(tenantId ? {} : { "idempotency-key": key.current }) }, body: JSON.stringify(tenantId ? { draft: payload, expectedRevision: revision } : { draft: payload }) });
      const result = await response.json().catch(() => null) as { tenantId?: string; error?: string } | null;
      if (!response.ok || !result?.tenantId) throw new Error(result?.error ?? "The draft didn’t save. Check the highlighted fields and try again.");
      router.push(`/internal/clients/${result.tenantId}`); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The draft didn’t save. Check the highlighted fields and try again."); setSaving(false); }
  }
  async function invite() {
    if (!tenantId) return; setSaving(true); setError(null); setNotice(null);
    const response = await fetch(`/api/internal/superadmin/clients/${tenantId}/invite`, { method: "POST", headers: { "idempotency-key": inviteKey.current } });
    if (!response.ok) { setError("The invitation wasn’t sent. Try again."); setSaving(false); return; }
    setNotice(`Invitation on its way to ${draft.ownerEmail}.`); setSaving(false);
  }
  return <form className="space-y-6" onSubmit={submit}>
    <Section title="Business and owner"><Grid>
      <L label="Business name"><Input required value={draft.name} onChange={(event) => { const name = event.target.value; setDraft((current) => ({ ...current, name, slug: !tenantId && current.slug === slugify(current.name) ? slugify(name) : current.slug })); }} /></L>
      <L label="Trade"><Input required value={draft.businessType} onChange={field("businessType")} /></L>
      <L label="Owner’s email" hint="They sign in with this address."><Input required type="email" value={draft.ownerEmail} onChange={field("ownerEmail")} /></L>
      <L label="Time zone"><NativeSelect className="w-full" value={draft.timezone} onChange={(event) => setDraft((current) => ({ ...current, timezone: event.target.value }))}>{[...new Set([draft.timezone, ...timezones])].map((zone) => <NativeSelectOption key={zone} value={zone}>{zone.replaceAll("_", " ")}</NativeSelectOption>)}</NativeSelect></L>
      <L label="ZIP codes they cover" hint="Separate with commas."><Input required value={String(draft.settings.serviceAreaZips)} onChange={setting("serviceAreaZips")} /></L>
      <L label="Cities they cover" hint="Separate with commas."><Input value={String(draft.settings.serviceAreaCities)} onChange={setting("serviceAreaCities")} /></L>
      <L label="Mailing address" hint="Shown at the bottom of emails."><Input required value={draft.settings.physicalAddress} onChange={setting("physicalAddress")} /></L>
      <L label="Emails are sent from" hint="Must match the approved sender."><Input required type="email" value={draft.settings.fromEmail} onChange={setting("fromEmail")} /></L>
      <L label="Internal ID" hint="Lowercase letters, numbers and hyphens."><Input required pattern="[a-z][a-z0-9-]+" value={draft.slug} onChange={field("slug")} /></L>
    </Grid></Section>

    <Section title="Services">
      <ul className="divide-y divide-border">{services.map((row, index) => <li className="grid gap-3 py-4 first:pt-0 md:grid-cols-[minmax(0,1.2fr)_7rem_minmax(0,1.5fr)_auto] md:items-end" key={index}>
        <L label="Name"><Input maxLength={120} required value={row.name} onChange={(event) => patchService(index, { name: event.target.value })} /></L>
        <L label="Minutes"><Input max={480} min={5} required type="number" value={row.minutes} onChange={(event) => patchService(index, { minutes: event.target.value })} /></L>
        <L label="Other names callers use"><Input value={row.aliases} onChange={(event) => patchService(index, { aliases: event.target.value })} /></L>
        <Button aria-label={`Remove ${row.name || "this service"}`} disabled={services.length === 1} onClick={() => setServices((rows) => rows.filter((_, i) => i !== index))} size="icon" type="button" variant="ghost"><Trash2 /></Button>
      </li>)}</ul>
      <Button onClick={() => setServices((rows) => [...rows, emptyService])} type="button" variant="outline"><Plus data-icon="inline-start" />Add a service</Button>
    </Section>

    <Section title="Appointment hours">
      <ul className="divide-y divide-border">{hours.map((row, day) => <li className="flex min-h-14 flex-wrap items-center gap-3 py-2" key={weekdays[day]}>
        <label className="flex w-36 items-center gap-3 text-sm font-medium"><input checked={row.open} className="size-4 accent-primary" onChange={(event) => patchHours(day, { open: event.target.checked })} type="checkbox" />{weekdays[day]}</label>
        {row.open ? <><Input aria-label={`${weekdays[day]} opens`} className="w-34 px-2 sm:w-32 sm:px-3" onChange={(event) => patchHours(day, { opens: event.target.value })} required type="time" value={row.opens} /><span className="text-sm text-muted-foreground">to</span><Input aria-label={`${weekdays[day]} closes`} className="w-34 px-2 sm:w-32 sm:px-3" onChange={(event) => patchHours(day, { closes: event.target.value })} required type="time" value={row.closes} /></> : <span className="text-sm text-muted-foreground">Closed</span>}
      </li>)}</ul>
    </Section>

    <Section title="Common questions">
      {faqs.length ? <ul className="divide-y divide-border">{faqs.map((row, index) => <li className="grid gap-3 py-4 first:pt-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] md:items-start" key={index}>
        <L label="Question"><Input value={row.question} onChange={(event) => patchFaq(index, { question: event.target.value })} /></L>
        <L label="Answer"><Textarea rows={2} value={row.answer} onChange={(event) => patchFaq(index, { answer: event.target.value })} /></L>
        <Button aria-label={`Remove ${row.question || "this question"}`} className="md:mt-7" onClick={() => setFaqs((rows) => rows.filter((_, i) => i !== index))} size="icon" type="button" variant="ghost"><Trash2 /></Button>
      </li>)}</ul> : <p className="text-sm text-muted-foreground">Add what callers ask most, like service call fees and warranties.</p>}
      <Button onClick={() => setFaqs((rows) => [...rows, { question: "", answer: "" }])} type="button" variant="outline"><Plus data-icon="inline-start" />Add a question</Button>
    </Section>

    <Section title="Prices, emergencies and hand-offs">
      <L label="Prices the receptionist can share"><Textarea maxLength={2000} value={draft.settings.priceInformation} onChange={setting("priceInformation")} /></L>
      <L label="Words that mean an emergency" hint="Separate with commas."><Input required value={String(draft.settings.emergencyKeywords)} onChange={setting("emergencyKeywords")} /></L>
      <L label="What to say in an emergency" hint="At least 20 characters."><Textarea required minLength={20} value={draft.settings.emergencyText} onChange={setting("emergencyText")} /></L>
      <L label="Words that hand the conversation to a person" hint="Separate with commas. Optional."><Input value={escalationKeywords} onChange={(event) => setEscalationKeywords(event.target.value)} /></L>
      {csv(escalationKeywords).length ? <L label="What to say when handing off" hint="At least 20 characters."><Textarea minLength={20} required value={escalationReply} onChange={(event) => setEscalationReply(event.target.value)} /></L> : null}
    </Section>

    <Surface className="sticky bottom-4 flex flex-wrap items-center gap-3 p-3 shadow-lg">
      <Button disabled={saving} type="submit">{saving ? "Saving…" : "Save draft"}</Button>
      {tenantId ? <Button disabled={saving} onClick={invite} type="button" variant="outline">Invite the owner</Button> : null}
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : notice ? <p className="text-sm" role="status">{notice}</p> : null}
    </Surface>
  </form>;
}
function Section({ title, children }: { title: string; children: React.ReactNode }) { return <section><Surface className="space-y-5 p-5 sm:p-6"><h2 className="type-section-title">{title}</h2>{children}</Surface></section>; }
function Grid({ children }: { children: React.ReactNode }) { return <div className="grid gap-5 md:grid-cols-2">{children}</div>; }
function L({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) { return <label className="flex flex-col gap-2 text-sm font-medium"><span>{label}</span>{children}{hint ? <span className="font-normal text-muted-foreground">{hint}</span> : null}</label>; }
