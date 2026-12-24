"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { SuperAdminClientDraft } from "@lobbystack/contracts";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { Textarea } from "@/components/ui/textarea";
import { emptyDraft } from "@/lib/client-template";

const days = [0, 1, 2, 3, 4, 5, 6];
const timezones = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"];
type ServiceRow = { name: string; slug: string; minutes: string; aliases: string };
type FaqRow = { question: string; answer: string };
type HoursRow = { open: boolean; opens: string; closes: string };
type Issue = { path: Array<string | number> };
const fieldNames = ["name", "businessType", "ownerEmail", "timezone", "serviceAreaZips", "serviceAreaCities", "physicalAddress", "fromEmail", "slug", "services", "hours", "faqs", "priceInformation", "emergencyKeywords", "emergencyText", "escalation"] as const;
type FieldName = (typeof fieldNames)[number] | "other";
const emptyService: ServiceRow = { name: "", slug: "", minutes: "60", aliases: "" };
/** Midnight at closing is stored as 1440 and shown by time inputs as 00:00. */
const clock = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const slugify = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 120);
const csv = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);

/** Which form field a rejected value belongs to. */
function fieldOf({ path }: Issue): FieldName {
  const parts = path[0] === "draft" ? path.slice(1) : path;
  const name = parts[0] === "settings" ? parts[1] : parts[0];
  return fieldNames.find((field) => field === name) ?? "other";
}

type Props = {
  /** The saved details, or a template when there is no `tenantId`. */
  initial?: SuperAdminClientDraft; tenantId?: string; revision?: number; version?: string; approvedSender?: string;
  /** The sender this client was last saved with. */
  savedSender?: string;
  live?: boolean; editable?: boolean; ownerVerified?: boolean;
};

export function ManagedClientForm({ initial, tenantId, revision, version, savedSender, approvedSender = "", live = false, editable = true, ownerVerified = false }: Props) {
  const { t, i18n } = useTranslation("internal");
  const router = useRouter();
  const [draft, setDraft] = useState(() => {
    const start = initial ?? emptyDraft;
    return { ...start, settings: { ...start.settings, fromEmail: approvedSender || start.settings.fromEmail } };
  });
  const [services, setServices] = useState<ServiceRow[]>(initial?.settings.services.length ? initial.settings.services.map((s) => ({ name: s.name, slug: s.slug, minutes: String(s.durationMinutes), aliases: s.aliases.join(", ") })) : [emptyService]);
  const [faqs, setFaqs] = useState<FaqRow[]>((initial?.settings.faqs ?? []).map((f) => ({ question: f.question, answer: f.answer })));
  const [hours, setHours] = useState<HoursRow[]>(() => days.map((day) => {
    const saved = initial?.hours.find((row) => row.dayOfWeek === day);
    if (saved) return { open: true, opens: clock(saved.openMinutes), closes: clock(saved.closeMinutes) };
    return { open: !initial && day > 0 && day < 6, opens: "08:00", closes: "17:00" };
  }));
  // Kept as typed text so commas survive while the operator is still typing.
  const [escalationKeywords, setEscalationKeywords] = useState(initial?.settings.escalation?.keywords.join(", ") ?? "");
  const [escalationReply, setEscalationReply] = useState(initial?.settings.escalation?.replyText ?? t("form.escalationDefault"));
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<FieldName[]>([]);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const saved = useRef<string | null>(null);
  // Only a save moves these. A refresh doesn't update the fields, so the older version has to be the one compared.
  const base = useRef({ revision, version });
  // Reused only when a create is retried, so a lost response can't make a second client.
  const createKey = useRef(crypto.randomUUID());

  const payload = completeDraft();
  const current = JSON.stringify(payload);
  saved.current ??= current;
  // The approved sender changed since this client was saved, so saving once moves them over.
  const [oldSender, setOldSender] = useState(Boolean(tenantId && approvedSender && savedSender && savedSender.toLowerCase() !== approvedSender.toLowerCase()));
  const dirty = editable && current !== saved.current;

  useEffect(() => { if (invalid.length) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(); }, [invalid]);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    // Links inside the console don't unload the page, so ask before following one.
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target === "_blank" || link.origin !== window.location.origin) return;
      event.preventDefault(); event.stopPropagation();
      setLeaving(`${link.pathname}${link.search}`);
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => { window.removeEventListener("beforeunload", unload); document.removeEventListener("click", click, true); };
  }, [dirty]);

  const weekday = useMemo(() => {
    const format = new Intl.DateTimeFormat(i18n.language, { weekday: "long", timeZone: "UTC" });
    return days.map((day) => { const name = format.format(new Date(Date.UTC(2023, 0, 1 + day))); return name.charAt(0).toLocaleUpperCase(i18n.language) + name.slice(1); });
  }, [i18n.language]);

  const patchService = (index: number, patch: Partial<ServiceRow>) => setServices((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const patchFaq = (index: number, patch: Partial<FaqRow>) => setFaqs((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const patchHours = (index: number, patch: Partial<HoursRow>) => setHours((rows) => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  const field = (name: keyof SuperAdminClientDraft) => (event: React.ChangeEvent<HTMLInputElement>) => setDraft((state) => ({ ...state, [name]: event.target.value }));
  const setting = (name: keyof SuperAdminClientDraft["settings"]) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft((state) => ({ ...state, settings: { ...state.settings, [name]: event.target.value } }));

  function completeDraft(): SuperAdminClientDraft {
    const time = (value: string) => { const [hour, minute] = value.split(":").map(Number); return hour! * 60 + minute!; };
    const ownerEmail = draft.ownerEmail.trim().toLowerCase();
    return {
      ...draft, ownerEmail,
      hours: hours.flatMap((row, dayOfWeek) => row.open ? [{ dayOfWeek, openMinutes: time(row.opens), closeMinutes: time(row.closes) || 1440 }] : []),
      settings: {
        ...draft.settings, ownerEmail,
        serviceAreaZips: csv(String(draft.settings.serviceAreaZips)), serviceAreaCities: csv(String(draft.settings.serviceAreaCities)), emergencyKeywords: csv(String(draft.settings.emergencyKeywords)),
        services: services.filter((row) => row.name.trim()).map((row) => ({ name: row.name.trim(), slug: row.slug || slugify(row.name), durationMinutes: Number(row.minutes), aliases: csv(row.aliases) })),
        faqs: faqs.filter((row) => row.question.trim() && row.answer.trim()).map((row) => ({ question: row.question.trim(), answer: row.answer.trim() })),
        escalation: csv(escalationKeywords).length ? { keywords: csv(escalationKeywords), replyText: escalationReply.trim() } : undefined,
      },
    };
  }

  async function submit(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(null); setInvalid([]);
    try {
      const response = await fetch(tenantId ? `/api/internal/superadmin/clients/${tenantId}/draft` : "/api/internal/superadmin/clients", {
        method: tenantId ? "PUT" : "POST",
        headers: { "content-type": "application/json", ...(tenantId ? {} : { "idempotency-key": createKey.current }) },
        body: JSON.stringify(tenantId ? { draft: payload, expectedRevision: base.current.revision, expectedVersion: base.current.version } : { draft: payload }),
      });
      const result = await response.json().catch(() => null) as { tenantId?: string; revision?: number; version?: string; error?: string; code?: string; issues?: Issue[] } | null;
      if (response.ok && result?.tenantId) {
        saved.current = current; setOldSender(false);
        if (!tenantId) { router.push(`/internal/clients/${result.tenantId}`); return; }
        base.current = { revision: result.revision ?? base.current.revision, version: result.version };
        // A service keeps its identity from here on, even if it's renamed next.
        setServices((rows) => rows.map((row) => ({ ...row, slug: row.slug || slugify(row.name) })));
        toast.success(t(live ? "form.savedLive" : "form.saved"));
        router.refresh();
      } else if (response.status < 500) {
        // A rejected attempt created nothing, so the corrected one is a new request.
        createKey.current = crypto.randomUUID();
        const fields: FieldName[] = result?.issues?.length ? [...new Set(result.issues.map(fieldOf))] : result?.code === "slug_taken" ? ["slug"] : [];
        setInvalid(fields);
        setError(result?.issues?.length ? t("form.fix", { count: fields.length, fields: fields.map((name) => t(`form.field.${name}`)).join(", ") }) : result?.code === "idempotency_conflict" ? t("form.maybeCreated") : result?.error ?? t("form.failed"));
      } else setError(t("form.failed"));
    } catch { setError(t("form.failed")); }
    setSaving(false);
  }

  const label = (name: FieldName, hint?: string) => ({ label: t(`form.field.${name}`), hint, error: invalid.includes(name) ? t(`form.error.${name}`) : undefined });
  const mark = (name: FieldName) => ({ "aria-invalid": invalid.includes(name) || undefined });
  const sectionError = (name: FieldName) => invalid.includes(name) ? <p className="text-sm text-destructive">{t(`form.error.${name}`)}</p> : null;

  return (
    <form className="flex flex-col gap-6" onSubmit={submit} ref={form}>
      {!editable ? <Note>{t("form.locked")}</Note> : live ? <Note>{t("form.liveNote")}</Note> : null}
      <fieldset className="flex min-w-0 flex-col gap-6" disabled={!editable}>
        <Section title={t("form.section.business")}>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <L {...label("name")}><Input {...mark("name")} maxLength={160} minLength={2} onChange={(event) => { const name = event.target.value; setDraft((state) => ({ ...state, name, slug: !tenantId && state.slug === slugify(state.name) ? slugify(name) : state.slug })); }} required value={draft.name} /></L>
            <L {...label("businessType")}><Input {...mark("businessType")} maxLength={64} minLength={2} onChange={field("businessType")} required value={draft.businessType} /></L>
            <L {...label("ownerEmail", t(ownerVerified ? "form.hint.ownerEmailVerified" : "form.hint.ownerEmail"))}><Input {...mark("ownerEmail")} onChange={field("ownerEmail")} required type="email" value={draft.ownerEmail} /></L>
            <L {...label("timezone")}><NativeSelect className="w-full" onChange={(event) => setDraft((state) => ({ ...state, timezone: event.target.value }))} value={draft.timezone}>{[...new Set([draft.timezone, ...timezones])].map((zone) => <NativeSelectOption key={zone} value={zone}>{zone.replaceAll("_", " ")}</NativeSelectOption>)}</NativeSelect></L>
            <L {...label("serviceAreaZips", t("form.hint.commas"))}><Input {...mark("serviceAreaZips")} onChange={setting("serviceAreaZips")} required value={String(draft.settings.serviceAreaZips)} /></L>
            <L {...label("serviceAreaCities", t("form.hint.commasOptional"))}><Input {...mark("serviceAreaCities")} onChange={setting("serviceAreaCities")} value={String(draft.settings.serviceAreaCities)} /></L>
            <L {...label("physicalAddress", t("form.hint.physicalAddress"))}><Input {...mark("physicalAddress")} minLength={10} onChange={setting("physicalAddress")} required value={draft.settings.physicalAddress} /></L>
            <L {...label("fromEmail", t(approvedSender ? "form.hint.fromEmail" : "form.hint.fromEmailTyped"))}><Input {...mark("fromEmail")} onChange={setting("fromEmail")} readOnly={Boolean(approvedSender)} required type="email" value={draft.settings.fromEmail} /></L>
            <L {...label("slug", t("form.hint.slug"))}><Input {...mark("slug")} maxLength={120} minLength={2} onChange={field("slug")} required value={draft.slug} /></L>
          </div>
        </Section>

        <Section title={t("form.section.services")}>
          {sectionError("services")}
          <ul className="divide-y">{services.map((row, index) => (
            <li className="grid grid-cols-1 gap-3 py-4 first:pt-0 md:grid-cols-[minmax(0,1.2fr)_7rem_minmax(0,1.5fr)_auto] md:items-end" key={index}>
              <L label={t("form.serviceName")}><Input {...mark("services")} maxLength={120} onChange={(event) => patchService(index, { name: event.target.value })} required value={row.name} /></L>
              <L label={t("form.serviceMinutes")}><Input max={480} min={5} onChange={(event) => patchService(index, { minutes: event.target.value })} required type="number" value={row.minutes} /></L>
              <L label={t("form.serviceAliases")}><Input {...mark("services")} onChange={(event) => patchService(index, { aliases: event.target.value })} value={row.aliases} /></L>
              <Button aria-label={t("form.remove", { name: row.name || t("form.thisService") })} disabled={services.length === 1} onClick={() => setServices((rows) => rows.filter((_, i) => i !== index))} size="icon" type="button" variant="ghost"><Trash2 /></Button>
            </li>
          ))}</ul>
          <Button onClick={() => setServices((rows) => [...rows, emptyService])} type="button" variant="outline"><Plus data-icon="inline-start" />{t("form.addService")}</Button>
        </Section>

        <Section title={t("form.section.hours")}>
          {sectionError("hours")}
          <ul className="divide-y">{hours.map((row, day) => (
            <li className="flex min-h-14 flex-wrap items-center gap-3 py-2" key={day}>
              <label className="flex min-h-9 w-36 items-center gap-3 text-sm font-medium"><Checkbox checked={row.open} disabled={!editable} onCheckedChange={(open) => patchHours(day, { open: open === true })} />{weekday[day]}</label>
              {row.open ? <>
                <Input {...mark("hours")} aria-label={t("form.opens", { day: weekday[day] })} className="w-34 px-2 sm:w-32 sm:px-3" onChange={(event) => patchHours(day, { opens: event.target.value })} required type="time" value={row.opens} />
                <span className="text-sm text-muted-foreground">{t("form.to")}</span>
                <Input {...mark("hours")} aria-label={t("form.closes", { day: weekday[day] })} className="w-34 px-2 sm:w-32 sm:px-3" onChange={(event) => patchHours(day, { closes: event.target.value })} required type="time" value={row.closes} />
              </> : <span className="text-sm text-muted-foreground">{t("form.closed")}</span>}
            </li>
          ))}</ul>
        </Section>

        <Section title={t("form.section.faqs")}>
          {sectionError("faqs")}
          {faqs.length ? <ul className="divide-y">{faqs.map((row, index) => (
            <li className="grid grid-cols-1 gap-3 py-4 first:pt-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] md:items-start" key={index}>
              <L label={t("form.question")}><Input {...mark("faqs")} onChange={(event) => patchFaq(index, { question: event.target.value })} required={Boolean(row.answer.trim())} value={row.question} /></L>
              <L label={t("form.answer")}><Textarea {...mark("faqs")} onChange={(event) => patchFaq(index, { answer: event.target.value })} required={Boolean(row.question.trim())} rows={2} value={row.answer} /></L>
              <Button aria-label={t("form.remove", { name: row.question || t("form.thisQuestion") })} className="md:mt-7" onClick={() => setFaqs((rows) => rows.filter((_, i) => i !== index))} size="icon" type="button" variant="ghost"><Trash2 /></Button>
            </li>
          ))}</ul> : <p className="text-sm text-muted-foreground">{t("form.noQuestions")}</p>}
          <Button onClick={() => setFaqs((rows) => [...rows, { question: "", answer: "" }])} type="button" variant="outline"><Plus data-icon="inline-start" />{t("form.addQuestion")}</Button>
        </Section>

        <Section title={t("form.section.scripts")}>
          <L {...label("priceInformation")}><Textarea {...mark("priceInformation")} maxLength={2000} onChange={setting("priceInformation")} value={draft.settings.priceInformation} /></L>
          <L {...label("emergencyKeywords", t("form.hint.commas"))}><Input {...mark("emergencyKeywords")} onChange={setting("emergencyKeywords")} required value={String(draft.settings.emergencyKeywords)} /></L>
          <L {...label("emergencyText", t("form.hint.twenty"))}><Textarea {...mark("emergencyText")} minLength={20} onChange={setting("emergencyText")} required value={draft.settings.emergencyText} /></L>
          <L {...label("escalation", t("form.hint.commasOptional"))}><Input {...mark("escalation")} onChange={(event) => setEscalationKeywords(event.target.value)} value={escalationKeywords} /></L>
          {csv(escalationKeywords).length ? <L hint={t("form.hint.twenty")} label={t("form.escalationReply")}><Textarea {...mark("escalation")} minLength={20} onChange={(event) => setEscalationReply(event.target.value)} required value={escalationReply} /></L> : null}
        </Section>
      </fieldset>

      {editable ? (
        <Surface className="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 p-3 shadow-lg">
          <Button disabled={Boolean(tenantId) && !dirty && !oldSender} loading={saving} loadingLabel={t("common.saving")} type="submit">{t(live ? "form.saveLive" : "form.save")}</Button>
          {error ? <p className="min-w-0 flex-1 text-sm text-destructive" role="alert">{error}</p> : dirty ? <p className="text-sm text-muted-foreground" role="status">{t("form.unsaved")}</p> : null}
        </Surface>
      ) : null}
      <ConfirmActionDialog cancelLabel={t("form.stay")} confirmLabel={t("form.leaveConfirm")} description={t("form.leaveBody")} onConfirm={() => { if (leaving) router.push(leaving); }} onOpenChange={(open) => { if (!open) setLeaving(null); }} open={leaving !== null} title={t("form.leave")} />
    </form>
  );
}

function Note({ children }: { children: ReactNode }) { return <p className="rounded-xl border bg-muted/40 px-4 py-3 text-sm leading-6">{children}</p>; }
function Section({ title, children }: { title: string; children: ReactNode }) { return <section><Surface className="flex flex-col items-start gap-5 p-5 *:w-full *:[button]:w-fit sm:p-6"><h2 className="type-section-title">{title}</h2>{children}</Surface></section>; }
function L({ label, hint, error, children }: { label: string; hint?: string | undefined; error?: string | undefined; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-2 text-sm font-medium"><span>{label}</span>{children}{error ? <span className="font-normal text-destructive">{error}</span> : hint ? <span className="font-normal text-muted-foreground">{hint}</span> : null}</label>;
}
