"use client";

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "@/lib/request-json";
import { normalizeBookingMode, type AppointmentChangePolicy, type BookingMode, type RuntimeLocale } from "@lobbystack/shared";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PhoneInput } from "@/components/ui/phone-input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { LoadError } from "@/components/load-error";
import { useTelemetry } from "@/components/product-analytics";
import { SettingGroup, SettingRow } from "@/components/setting-row";
import { selectActiveBusiness } from "@/lib/active-business";

type AgentBasicSettingsPageProps = {
  businessId: string;
  canManageTenant: boolean;
};

export function resolveTransferNumberForSave({
  rawInputValue,
  validTransferNumber,
}: {
  rawInputValue: string;
  validTransferNumber: string;
}):
  | { ok: true; value: string | null }
  | { ok: false; errorKey: "agent:fields.transferNumber.errors.invalid" } {
  const trimmedVisibleTransferNumber = rawInputValue.trim();
  if (trimmedVisibleTransferNumber.length === 0) {
    return { ok: true, value: null };
  }

  const trimmedTransferNumber = validTransferNumber.trim();
  if (trimmedTransferNumber.length > 0) {
    return { ok: true, value: trimmedTransferNumber };
  }

  return {
    ok: false,
    errorKey: "agent:fields.transferNumber.errors.invalid",
  };
}

export function buildAppointmentChangePolicyForSave({
  allowCancel,
  allowReschedule,
  requireOtp,
}: {
  allowCancel: boolean;
  allowReschedule: boolean;
  requireOtp: boolean;
}): AppointmentChangePolicy {
  return {
    enabled: allowCancel || allowReschedule,
    allowCancel,
    allowReschedule,
    verificationMode: requireOtp ? "otp_required" : "phone_match_and_facts",
  };
}

type Profile = { greeting: string; transferNumber: string | null; transferMode: string; appointmentChangePolicy: AppointmentChangePolicy | null; bookingMode: BookingMode };
type ProfilePatch = { locale?: RuntimeLocale; greeting?: string; transferNumber?: string | null; appointmentChangePolicy?: AppointmentChangePolicy; bookingMode?: BookingMode };
type Setting = "greeting" | "default_locale" | "transfer_number" | "booking_mode" | "appointment_change_policy";

export function AgentBasicSettingsPage({ businessId, canManageTenant }: AgentBasicSettingsPageProps) {
  const { i18n, t } = useTranslation(["agent", "common"]);
  const telemetry = useTelemetry();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["agent-settings", businessId],
    queryFn: () => requestJson<{ business: { defaultLocale: RuntimeLocale } | null; profile: Profile | null }>(`/api/agent?businessId=${encodeURIComponent(businessId)}`),
    enabled: Boolean(businessId),
  });
  const configuration = query.data;

  const [greeting, setGreeting] = useState("");
  const [locale, setLocale] = useState<RuntimeLocale>("en");
  const [transferNumber, setTransferNumber] = useState("");
  const [transferNumberInputValue, setTransferNumberInputValue] = useState("");
  const [transferError, setTransferError] = useState<string | null>(null);
  const [allowCancel, setAllowCancel] = useState(true);
  const [allowReschedule, setAllowReschedule] = useState(true);
  const [requireOtp, setRequireOtp] = useState(false);
  const [bookingMode, setBookingMode] = useState<BookingMode>("instant");
  const [saving, setSaving] = useState<Setting | null>(null);

  useEffect(() => {
    if (!configuration) return;
    const { profile, business } = configuration;
    const policy = profile?.appointmentChangePolicy;
    setLocale(business?.defaultLocale ?? "en");
    setGreeting(profile?.greeting ?? "");
    setTransferNumber(profile?.transferNumber ?? "");
    setTransferNumberInputValue(profile?.transferNumber ?? "");
    setBookingMode(normalizeBookingMode(profile?.bookingMode));
    setAllowCancel(policy?.allowCancel ?? true);
    setAllowReschedule(policy?.allowReschedule ?? true);
    setRequireOtp(policy?.verificationMode === "otp_required");
  }, [configuration]);

  /** Sends only the setting that changed, so saving one never overwrites another. */
  async function save(setting: Setting, patch: ProfilePatch, undo?: () => void): Promise<void> {
    if (!canManageTenant || saving) return;
    setSaving(setting);
    try {
      await requestJson(`/api/agent?businessId=${encodeURIComponent(businessId)}`, { method: "PATCH", body: JSON.stringify({ businessId, ...patch }) });
      telemetry.track("web.agent.settings_saved", { businessId, setting });
      toast.success(t("agent:actions.saved"));
      await queryClient.invalidateQueries({ queryKey: ["agent-settings", businessId] });
    } catch {
      undo?.();
      toast.error(t("agent:actions.saveFailed"));
    } finally {
      setSaving(null);
    }
  }

  function saveTransferNumber() {
    const resolved = resolveTransferNumberForSave({ rawInputValue: transferNumberInputValue, validTransferNumber: transferNumber });
    if (!resolved.ok) { setTransferError(t(resolved.errorKey)); return; }
    void save("transfer_number", { transferNumber: resolved.value });
  }

  function savePolicy(next: { allowCancel?: boolean; allowReschedule?: boolean; requireOtp?: boolean }, undo: () => void) {
    void save("appointment_change_policy", { appointmentChangePolicy: buildAppointmentChangePolicyForSave({ allowCancel, allowReschedule, requireOtp, ...next }) }, undo);
  }

  if (query.isError) return <LoadError onRetry={() => void query.refetch()} retrying={query.isFetching} title={t("agent:loadFailed")} />;
  if (!configuration) return <div aria-busy="true" className="flex flex-col gap-8"><Skeleton className="h-72 w-full rounded-xl" /><Skeleton className="h-56 w-full rounded-xl" /></div>;

  const locked = !canManageTenant || saving !== null;
  const toggles = [
    { key: "allowCancel", value: allowCancel, set: setAllowCancel },
    { key: "allowReschedule", value: allowReschedule, set: setAllowReschedule },
    { key: "requireOtp", value: requireOtp, set: setRequireOtp },
  ] as const;

  return (
    <div className="flex flex-col gap-10">
      {!canManageTenant ? <p className="text-sm text-muted-foreground">{t("agent:readOnly")}</p> : null}
      <SettingGroup title={t("agent:fields.defaults.title")}>
        <SettingRow hint={t("agent:fields.greeting.hint")} htmlFor="agent-greeting" label={t("agent:fields.greeting.label")} stacked>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Textarea className="min-h-20 sm:max-w-2xl" disabled={!canManageTenant} id="agent-greeting" maxLength={2000} onChange={(event) => setGreeting(event.target.value)} placeholder={t("agent:fields.greeting.placeholder")} value={greeting} />
            {canManageTenant ? <Button className="self-start sm:self-end" disabled={locked || !greeting.trim()} loading={saving === "greeting"} loadingLabel={t("agent:actions.saving")} onClick={() => void save("greeting", { greeting: greeting.trim() })} type="button" variant="outline">{t("agent:actions.save")}</Button> : null}
          </div>
        </SettingRow>
        <SettingRow hint={t("agent:fields.transferNumber.hint")} htmlFor="agent-transfer-number" label={t("agent:fields.transferNumber.label")} stacked>
          <div className="flex flex-wrap items-center gap-3">
            <PhoneInput
              aria-describedby={transferError ? "agent-transfer-error" : undefined}
              aria-invalid={transferError ? true : undefined}
              className="w-full min-w-0 sm:w-56"
              containerClassName="w-full sm:w-fit"
              disabled={!canManageTenant}
              id="agent-transfer-number"
              locale={i18n.language}
              maxLength={18}
              onChange={(value) => { setTransferNumber(value ?? ""); setTransferError(null); }}
              onRawValueChange={(value) => { setTransferNumberInputValue(value); setTransferError(null); }}
              {...(transferNumber ? { value: transferNumber } : {})}
            />
            {canManageTenant ? <Button disabled={locked} loading={saving === "transfer_number"} loadingLabel={t("agent:actions.saving")} onClick={saveTransferNumber} type="button" variant="outline">{t("agent:actions.save")}</Button> : null}
          </div>
          {transferError ? <p className="mt-2 text-sm text-destructive" id="agent-transfer-error" role="alert">{transferError}</p> : null}
        </SettingRow>
        <SettingRow hint={t("agent:fields.defaultLocale.hint")} htmlFor="agent-default-language" label={t("agent:fields.defaultLocale.label")}>
          <NativeSelect className="w-full sm:w-48" disabled={locked} id="agent-default-language" onChange={(event) => { const previous = locale; const next = event.target.value as RuntimeLocale; setLocale(next); void save("default_locale", { locale: next }, () => setLocale(previous)); }} value={locale}>
            <NativeSelectOption value="en">{t("common:language.english")}</NativeSelectOption>
            <NativeSelectOption value="fr">{t("common:language.french")}</NativeSelectOption>
          </NativeSelect>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t("agent:booking.title")}>
        <SettingRow hint={t(`agent:booking.mode.descriptions.${bookingMode}`)} label={t("agent:booking.mode.label")}>
          <NativeSelect aria-label={t("agent:booking.mode.label")} className="w-full sm:w-48" disabled={locked} id="agent-booking-mode" onChange={(event) => { const previous = bookingMode; const next = normalizeBookingMode(event.target.value); setBookingMode(next); void save("booking_mode", { bookingMode: next }, () => setBookingMode(previous)); }} value={bookingMode}>
            <NativeSelectOption value="instant">{t("agent:booking.mode.options.instant")}</NativeSelectOption>
            <NativeSelectOption value="request">{t("agent:booking.mode.options.request")}</NativeSelectOption>
            <NativeSelectOption value="off">{t("agent:booking.mode.options.off")}</NativeSelectOption>
          </NativeSelect>
        </SettingRow>
        {toggles.map((toggle) => (
          <SettingRow hint={t(`agent:appointmentChanges.${toggle.key}.hint`)} inline key={toggle.key} label={t(`agent:appointmentChanges.${toggle.key}.label`)}>
            <Switch aria-label={t(`agent:appointmentChanges.${toggle.key}.label`)} checked={toggle.value} disabled={locked} onCheckedChange={(checked) => { toggle.set(checked); savePolicy({ [toggle.key]: checked }, () => toggle.set(!checked)); }} />
          </SettingRow>
        ))}
      </SettingGroup>
    </div>
  );
}

export function LiveAgentBasicSettingsSurface() {
  const { t } = useTranslation("agent");
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Array<{ businessId: string; name: string; active: boolean; role: string }> }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  if (businesses.isError) return <LoadError onRetry={() => void businesses.refetch()} retrying={businesses.isFetching} title={t("loadFailed")} />;
  return <AgentBasicSettingsPage businessId={business?.businessId ?? ""} canManageTenant={Boolean(business && ["business_owner", "business_admin"].includes(business.role))} />;
}
