"use client";

import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { LoadError } from "@/components/load-error";
import { SectionBlock } from "@/components/section-block";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { Switch } from "@/components/ui/switch";
import { selectActiveBusiness } from "@/lib/active-business";
import { requestJson, saveErrorMessage } from "@/lib/request-json";

type Business = {
  businessId: string;
  name: string;
  timezone?: string;
  businessType?: string;
  websiteUrl?: string | null;
  active: boolean;
  role: string;
};

export type BusinessHoursWindow = {
  dayOfWeek: number;
  openMinutes: number;
  closeMinutes: number;
};

type HoursDraft = { enabled: boolean; opens: string; closes: string };

const businessTypes = ["hvac", "plumbing", "electrical", "garage_door", "roofing", "service_company"];
const mainTimezones = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"];

/** Always lists the saved zone, even one this browser doesn't know. */
function allTimezones(current: string): string[] {
  return [...new Set([...(current ? [current] : []), ...Intl.supportedValuesOf("timeZone")])].sort();
}

function isAllDay(row: HoursDraft): boolean {
  return row.opens === "00:00" && row.closes === "24:00";
}

const defaultHours: HoursDraft[] = Array.from({ length: 7 }, () => ({ enabled: false, opens: "09:00", closes: "17:00" }));

function toTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function fromTime(value: string): number {
  const [hours, minutes] = value.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

export function hoursDraftFromWindows(windows: BusinessHoursWindow[]): HoursDraft[] {
  return defaultHours.map((fallback, dayOfWeek) => {
    const window = windows.find((row) => row.dayOfWeek === dayOfWeek);
    return window ? { enabled: true, opens: toTime(window.openMinutes), closes: toTime(window.closeMinutes) } : { ...fallback };
  });
}

export function hoursWindowsFromDraft(draft: HoursDraft[]): BusinessHoursWindow[] {
  return draft.flatMap((row, dayOfWeek) => row.enabled ? [{ dayOfWeek, openMinutes: fromTime(row.opens), closeMinutes: fromTime(row.closes) }] : []);
}

export function LiveBusinessSettingsSurface() {
  const { i18n, t } = useTranslation("settings");
  const queryClient = useQueryClient();
  const nameId = useId();
  const timezoneId = useId();
  const typeId = useId();
  const websiteId = useId();
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses"),
  });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const canManage = Boolean(business && ["business_owner", "business_admin"].includes(business.role));
  const hours = useQuery({
    queryKey: ["business-hours", business?.businessId],
    enabled: Boolean(business),
    queryFn: () => requestJson<{ hours: BusinessHoursWindow[] }>(`/api/business-hours?businessId=${encodeURIComponent(business!.businessId)}`),
  });
  const [profile, setProfile] = useState({ name: "", timezone: "", businessType: "", websiteUrl: "" });
  const [hoursDraft, setHoursDraft] = useState<HoursDraft[]>(defaultHours.map((row) => ({ ...row })));

  useEffect(() => {
    if (!business) return;
    setProfile({
      name: business.name,
      timezone: business.timezone ?? "UTC",
      businessType: business.businessType ?? "service_company",
      websiteUrl: business.websiteUrl ?? "",
    });
  }, [business]);

  useEffect(() => {
    if (hours.data) setHoursDraft(hoursDraftFromWindows(hours.data.hours));
  }, [hours.data]);

  const saveProfile = useMutation({
    mutationFn: () => requestJson(`/api/businesses?businessId=${encodeURIComponent(business!.businessId)}`, {
      method: "PATCH",
      body: JSON.stringify({ ...profile, websiteUrl: profile.websiteUrl.trim() || null }),
    }),
    onSuccess: async () => {
      toast.success(t("businessProfile.saved"));
      await queryClient.invalidateQueries({ queryKey: ["businesses"] });
    },
    onError: (error) => toast.error(saveErrorMessage(error, t("saveFailed"), i18n.language)),
  });
  const saveHours = useMutation({
    mutationFn: () => requestJson(`/api/business-hours?businessId=${encodeURIComponent(business!.businessId)}`, {
      method: "PUT",
      body: JSON.stringify({ hours: hoursWindowsFromDraft(hoursDraft) }),
    }),
    onSuccess: async () => {
      toast.success(t("businessHours.saved"));
      await queryClient.invalidateQueries({ queryKey: ["business-hours", business?.businessId] });
    },
    onError: (error) => toast.error(saveErrorMessage(error, t("saveFailed"), i18n.language)),
  });

  if (businesses.isError || hours.isError) return <LoadError onRetry={() => void (businesses.isError ? businesses : hours).refetch()} retrying={businesses.isFetching || hours.isFetching} title={t("businessProfile.loadFailed")} />;
  if (businesses.isLoading || (business && hours.isLoading)) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (!business) return <p className="text-sm text-muted-foreground">{t("businessProfile.unavailable")}</p>;

  const updateHours = (dayOfWeek: number, patch: Partial<HoursDraft>) => {
    setHoursDraft((current) => current.map((row, index) => index === dayOfWeek ? { ...row, ...patch } : row));
  };
  const copyMonday = () => setHoursDraft((current) => current.map((row, index) => index >= 1 && index <= 5 ? { ...current[1]! } : row));
  const invalidDays = hoursDraft.map((row) => row.enabled && fromTime(row.closes) <= fromTime(row.opens));
  const typeOptions = businessTypes.includes(profile.businessType) || !profile.businessType ? businessTypes : [profile.businessType, ...businessTypes];
  const otherTimezones = allTimezones(profile.timezone).filter((zone) => !mainTimezones.includes(zone));

  return <div className="flex flex-col gap-10">
    {!canManage ? <p className="text-sm text-muted-foreground">{t("businessProfile.readOnly")}</p> : null}
    <SectionBlock id="business-profile" title={t("businessProfile.title")} description={t("businessProfile.description")}>
      <Surface className="p-5">
        <form className="flex flex-col gap-6" onSubmit={(event) => { event.preventDefault(); if (canManage) saveProfile.mutate(); }}>
          <FieldGroup className="grid gap-6 md:grid-cols-2">
            <Field><FieldLabel htmlFor={nameId}>{t("businessProfile.fields.name")}</FieldLabel><Input id={nameId} disabled={!canManage} required value={profile.name} onChange={(event) => setProfile((current) => ({ ...current, name: event.target.value }))} /></Field>
            <Field><FieldLabel htmlFor={typeId}>{t("businessProfile.fields.type")}</FieldLabel><NativeSelect className="w-full" id={typeId} disabled={!canManage} value={profile.businessType} onChange={(event) => setProfile((current) => ({ ...current, businessType: event.target.value }))}>
              {typeOptions.map((type) => <NativeSelectOption key={type} value={type}>{t(`businessProfile.types.${type}`, { defaultValue: type })}</NativeSelectOption>)}
            </NativeSelect></Field>
            <Field><FieldLabel htmlFor={timezoneId}>{t("businessProfile.fields.timezone")}</FieldLabel><NativeSelect className="w-full" id={timezoneId} disabled={!canManage} value={profile.timezone} onChange={(event) => setProfile((current) => ({ ...current, timezone: event.target.value }))}>
              <NativeSelectOptGroup label={t("businessProfile.timezones.us")}>{mainTimezones.map((zone) => <NativeSelectOption key={zone} value={zone}>{t(`businessProfile.timezones.${zone.split("/")[1]}`)}</NativeSelectOption>)}</NativeSelectOptGroup>
              <NativeSelectOptGroup label={t("businessProfile.timezones.other")}>{otherTimezones.map((zone) => <NativeSelectOption key={zone} value={zone}>{zone.replaceAll("_", " ")}</NativeSelectOption>)}</NativeSelectOptGroup>
            </NativeSelect></Field>
            <Field><FieldLabel htmlFor={websiteId}>{t("businessProfile.fields.website")}</FieldLabel><Input id={websiteId} disabled={!canManage} placeholder="https://" type="url" value={profile.websiteUrl} onChange={(event) => setProfile((current) => ({ ...current, websiteUrl: event.target.value }))} /></Field>
          </FieldGroup>
          {canManage ? <Button className="self-start" loading={saveProfile.isPending} loadingLabel={t("businessProfile.saving")} type="submit">{t("businessProfile.save")}</Button> : null}
        </form>
      </Surface>
    </SectionBlock>

    <SectionBlock id="business-hours" title={t("businessHours.title")} description={t("businessHours.description")}>
      <Surface className="divide-y divide-border">
        {hoursDraft.map((row, dayOfWeek) => {
          const day = t(`businessHours.days.${dayOfWeek}`);
          const allDay = isAllDay(row);
          return <div className="flex flex-col gap-3 px-5 py-4 sm:min-h-17 sm:flex-row sm:items-center" key={dayOfWeek}>
            <div className="flex items-center gap-3 sm:w-40">
              <Switch aria-label={t("businessHours.enabled", { day })} checked={row.enabled} disabled={!canManage} onCheckedChange={(enabled) => updateHours(dayOfWeek, { enabled })} />
              <span className="type-item-title">{day}</span>
            </div>
            {!row.enabled ? <p className="text-sm text-muted-foreground">{t("businessHours.closed")}</p> : <div className="flex flex-1 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                {allDay ? <p className="text-sm">{t("businessHours.allDayOpen")}</p> : <div className="flex items-center gap-2">
                  <Input aria-invalid={invalidDays[dayOfWeek] || undefined} aria-label={t("businessHours.opens", { day })} className="w-34 px-2 sm:w-32 sm:px-3" disabled={!canManage} type="time" value={row.opens} onChange={(event) => updateHours(dayOfWeek, { opens: event.target.value })} />
                  <span className="text-sm text-muted-foreground">{t("businessHours.to")}</span>
                  <Input aria-invalid={invalidDays[dayOfWeek] || undefined} aria-label={t("businessHours.closes", { day })} className="w-34 px-2 sm:w-32 sm:px-3" disabled={!canManage} type="time" value={row.closes === "24:00" ? "00:00" : row.closes} onChange={(event) => updateHours(dayOfWeek, { closes: event.target.value === "00:00" ? "24:00" : event.target.value })} />
                </div>}
                <label className="flex items-center gap-2 text-sm"><Checkbox aria-label={t("businessHours.allDayLabel", { day })} checked={allDay} disabled={!canManage} onCheckedChange={(checked) => updateHours(dayOfWeek, checked ? { opens: "00:00", closes: "24:00" } : { opens: "09:00", closes: "17:00" })} />{t("businessHours.allDay")}</label>
              </div>
              {invalidDays[dayOfWeek] ? <p className="text-sm text-destructive" role="alert">{t("businessHours.invalid")}</p> : null}
            </div>}
          </div>;
        })}
        {canManage ? <div className="flex flex-wrap gap-3 p-5"><Button disabled={invalidDays.some(Boolean)} loading={saveHours.isPending} loadingLabel={t("businessHours.saving")} onClick={() => saveHours.mutate()} type="button">{t("businessHours.save")}</Button><Button onClick={copyMonday} type="button" variant="ghost">{t("businessHours.copyMonday")}</Button></div> : null}
      </Surface>
    </SectionBlock>
  </div>;
}
