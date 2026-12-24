"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { LmcBusinessSettings } from "@lobbystack/contracts";
import { toast } from "sonner";
import { EmptyState, LoadError } from "@/components/load-error";
import { SettingGroup, SettingRow } from "@/components/setting-row";
import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { selectActiveBusiness } from "@/lib/active-business";
import { isTenantCapabilityDisabled, requestJson } from "@/lib/request-json";
import { createLmcFormSnippet } from "@/lib/lmc-form-snippet";

type Settings = {
  config: LmcBusinessSettings | null;
  enabled: boolean;
  catalog: { id: string; name: string }[];
  senderEmail: string;
  role: string;
  providerMode: string;
};
const split = (text: string) =>
  text
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

export function LiveLmcSettingsSurface() {
  const { t } = useTranslation("lmc");
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: ({ signal }) =>
      requestJson<{ businesses: { businessId: string; active: boolean; emailAutomationEnabled?: boolean }[] }>(
        "/api/businesses",
        { signal },
      ),
  });
  const business = selectActiveBusiness(businesses.data?.businesses);
  if (businesses.isError) return <LoadError onRetry={() => void businesses.refetch()} retrying={businesses.isFetching} title={t("emailSettings.loadFailed")} />;
  if (businesses.isPending) return <SettingsSkeleton />;
  if (!business) return <EmptyState title={t("noWorkspace")} />;
  if (business.emailAutomationEnabled === false) return <div role="status"><EmptyState title={t("emailDisabled")} /></div>;
  return (
    <EmailSettings key={business.businessId} businessId={business.businessId} />
  );
}

function EmailSettings({ businessId }: { businessId: string }) {
  const { t } = useTranslation("lmc");
  const settings = useQuery({
    queryKey: ["lmc-settings", businessId],
    queryFn: ({ signal }) =>
      requestJson<Settings>(
        `/api/lmc/settings?businessId=${encodeURIComponent(businessId)}`,
        { signal },
      ),
    retry: (failureCount, error) => !isTenantCapabilityDisabled(error) && failureCount < 3,
  });
  if (settings.isError && isTenantCapabilityDisabled(settings.error)) return <div role="status"><EmptyState title={t("emailDisabled")} /></div>;
  if (settings.isError && !settings.data) return <LoadError onRetry={() => void settings.refetch()} retrying={settings.isFetching} title={t("emailSettings.loadFailed")} />;
  if (!settings.data) return <SettingsSkeleton />;
  return <SettingsForm businessId={businessId} initial={settings.data} />;
}

function SettingsSkeleton() {
  return <div aria-busy="true" className="flex flex-col gap-10"><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></div>;
}

function SettingsForm({
  businessId,
  initial,
}: {
  businessId: string;
  initial: Settings;
}) {
  const { t } = useTranslation("lmc");
  const [config, setConfig] = useState<LmcBusinessSettings>(
    () =>
      initial.config ?? {
        ownerEmail: "",
        fromEmail: initial.senderEmail,
        physicalAddress: "",
        serviceAreaZips: [],
        serviceAreaCities: [],
        services: [],
        emergencyKeywords: ["active leak", "storm damage"],
        emergencyText: "",
        priceInformation: "",
        tone: "professional",
        confidenceThreshold: 0.8,
        tools: ["availability", "book", "reschedule", "cancel", "handoff"],
        followups: {
          enabled: false,
          maxTouches: 3,
          delaysHours: [24, 72, 168],
          dailyCap: 100,
        },
      },
  );
  const [enabled, setEnabled] = useState(initial.enabled);
  const [zips, setZips] = useState(config.serviceAreaZips.join(", "));
  const [cities, setCities] = useState(config.serviceAreaCities.join(", "));
  const [keywords, setKeywords] = useState(config.emergencyKeywords.join(", "));
  const [delays, setDelays] = useState(config.followups.delaysHours.join(", "));
  const [captureToken, setCaptureToken] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [configured, setConfigured] = useState(Boolean(initial.config));
  const [saved, setSaved] = useState(false);
  const admin = ["business_admin", "business_owner", "platform_admin"].includes(
    initial.role,
  );
  const endpoint = `/api/lmc/settings?businessId=${encodeURIComponent(businessId)}`;
  const save = useMutation({
    mutationFn: () =>
      requestJson<{ captureToken?: string }>(endpoint, {
        method: "PUT",
        body: JSON.stringify({
          enabled,
          config: {
            ...config,
            fromEmail: initial.senderEmail,
            serviceAreaZips: split(zips),
            serviceAreaCities: split(cities),
            emergencyKeywords: split(keywords),
            followups: {
              ...config.followups,
              delaysHours: split(delays).map(Number),
            },
          },
        }),
      }),
    onSuccess: (result) => {
      toast.success(t("emailSettings.saved"));
      setSaved(true);
      setConfigured(true);
      if (result.captureToken) setCaptureToken(result.captureToken);
    },
  });
  const rotate = useMutation({
    mutationFn: () =>
      requestJson<{ captureToken: string }>(
        `/api/lmc/settings/capture-token?businessId=${encodeURIComponent(businessId)}`,
        { method: "POST" },
      ),
    onSuccess: (result) => {
      setCaptureToken(result.captureToken);
      setConfirmRotate(false);
    },
  });
  const update = <K extends keyof LmcBusinessSettings>(
    key: K,
    value: LmcBusinessSettings[K],
  ) => {
    setConfig((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };
  const field = (name: string, input: ReactNode, hint?: string) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label className="text-sm font-medium" htmlFor={`email-${name}`}>{t(`emailSettings.${name}`)}</label>
      {input}
      {hint ? <p className="text-sm text-muted-foreground">{hint}</p> : null}
    </div>
  );
  const locked = !admin || save.isPending || rotate.isPending;
  const followups = config.followups;
  const updateFollowups = (change: Partial<typeof followups>) => update("followups", { ...followups, ...change });
  const typed = (set: (value: string) => void) => (event: { target: { value: string } }) => { set(event.target.value); setSaved(false); };
  return (
    <div className="flex flex-col gap-10">
      <form
        className="ph-no-capture"
        onSubmit={(event) => {
          event.preventDefault();
          if (admin && !save.isPending) save.mutate();
        }}
      >
        <fieldset className="flex min-w-0 flex-col gap-10" disabled={locked}>
          {!admin ? <p className="text-sm text-muted-foreground">{t("emailSettings.readOnly")}</p> : null}
          <SettingGroup
            description={t("emailSettings.description")}
            title={<span className="flex flex-wrap items-center gap-3">{t("emailSettings.title")}{initial.providerMode === "fake" ? <StatusPill tone="quiet">{t("emailSettings.fake")}</StatusPill> : null}</span>}
          >
            <SettingRow inline label={t("emailSettings.enabled")}>
              <Switch aria-label={t("emailSettings.enabled")} checked={enabled} disabled={locked} onCheckedChange={(checked) => { setEnabled(checked); setSaved(false); }} />
            </SettingRow>
            <div className="grid gap-5 p-5 sm:grid-cols-2">
              {field("owner", <Input id="email-owner" type="email" required maxLength={320} value={config.ownerEmail} onChange={(event) => update("ownerEmail", event.target.value)} />)}
              {field("sender", <Input id="email-sender" className="bg-muted" readOnly value={initial.senderEmail} />)}
              <div className="sm:col-span-2">
                {field("address", <Textarea id="email-address" required minLength={10} maxLength={500} value={config.physicalAddress} onChange={(event) => update("physicalAddress", event.target.value)} />)}
              </div>
              {field("zips", <Input id="email-zips" required value={zips} onChange={typed(setZips)} />)}
              {field("cities", <Input id="email-cities" value={cities} onChange={typed(setCities)} />)}
            </div>
          </SettingGroup>

          <SettingGroup
            description={<>{t("emailSettings.catalogHelp")} <Link className="rounded-sm font-medium text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" href="/agent/services">{t("emailSettings.manageServices")}</Link></>}
            title={t("emailSettings.services")}
          >
            {initial.catalog.length === 0 ? <p className="p-5 text-sm text-muted-foreground">{t("emailSettings.noServices")}</p> : null}
            {initial.catalog.map((service) => {
              const selected = config.services.find((item) => item.id === service.id);
              return (
                <div className="flex flex-col gap-3 p-5" key={service.id}>
                  <div className="flex items-center justify-between gap-6">
                    <span className="type-item-title min-w-0 break-words">{service.name}</span>
                    <Switch
                      aria-label={service.name} checked={Boolean(selected)} disabled={locked}
                      onCheckedChange={(checked) => update("services", checked ? [...config.services, { ...service, aliases: [] }] : config.services.filter((item) => item.id !== service.id))}
                    />
                  </div>
                  {selected ? <Aliases id={service.id} onChange={(aliases) => update("services", config.services.map((item) => item.id === service.id ? { ...item, aliases } : item))} value={selected.aliases} /> : null}
                </div>
              );
            })}
          </SettingGroup>

          <SettingGroup title={t("emailSettings.repliesTitle")}>
            <div className="flex flex-col gap-5 p-5">
              {field(
                "tone",
                <NativeSelect id="email-tone" className="w-full sm:w-56" value={config.tone} onChange={(event) => update("tone", event.target.value as LmcBusinessSettings["tone"])}>
                  {["professional", "friendly", "concise"].map((value) => <NativeSelectOption key={value} value={value}>{t(`emailSettings.tones.${value}`)}</NativeSelectOption>)}
                </NativeSelect>,
              )}
              {field("prices", <Textarea id="email-prices" maxLength={2000} value={config.priceInformation} onChange={(event) => update("priceInformation", event.target.value)} />)}
              {field("keywords", <Input id="email-keywords" required value={keywords} onChange={typed(setKeywords)} />)}
              {field("emergency", <Textarea id="email-emergency" required minLength={20} maxLength={2000} value={config.emergencyText} onChange={(event) => update("emergencyText", event.target.value)} />)}
            </div>
          </SettingGroup>

          <SettingGroup title={t("emailSettings.tools")}>
            {(["availability", "book", "reschedule", "cancel", "handoff"] as const).map((tool) => (
              <SettingRow inline key={tool} label={t(`emailSettings.toolNames.${tool}`)}>
                <Switch
                  aria-label={t(`emailSettings.toolNames.${tool}`)} checked={config.tools.includes(tool)} disabled={locked}
                  onCheckedChange={(checked) => update("tools", checked ? [...config.tools, tool] : config.tools.filter((item) => item !== tool))}
                />
              </SettingRow>
            ))}
            <div className="p-5">
              {field("confidence", <Input id="email-confidence" className="sm:w-56" type="number" required min={0.5} max={1} step={0.05} value={config.confidenceThreshold} onChange={(event) => update("confidenceThreshold", Number(event.target.value))} />)}
            </div>
          </SettingGroup>

          <SettingGroup description={t("emailSettings.followupHelp")} title={t("emailSettings.followupsTitle")}>
            <SettingRow inline label={t("emailSettings.followups")}>
              <Switch aria-label={t("emailSettings.followups")} checked={followups.enabled} disabled={locked} onCheckedChange={(checked) => updateFollowups({ enabled: checked })} />
            </SettingRow>
            <div className="grid gap-5 p-5 sm:grid-cols-2">
              {field("maxTouches", <Input id="email-maxTouches" type="number" required min={0} max={3} value={followups.maxTouches} onChange={(event) => updateFollowups({ maxTouches: Number(event.target.value) })} />)}
              {field("dailyCap", <Input id="email-dailyCap" type="number" required min={0} max={1000} value={followups.dailyCap} onChange={(event) => updateFollowups({ dailyCap: Number(event.target.value) })} />)}
              <div className="sm:col-span-2">{field("delays", <Input id="email-delays" value={delays} onChange={typed(setDelays)} />)}</div>
            </div>
          </SettingGroup>

          {admin ? (
            <div className="flex flex-wrap items-center gap-4">
              <Button loading={save.isPending} loadingLabel={t("saving")} type="submit">{t("emailSettings.save")}</Button>
              {save.isError ? <p className="text-sm text-destructive" role="alert">{t("emailSettings.saveFailed")}</p>
                : saved ? <p className="text-sm text-muted-foreground" role="status">{t("emailSettings.saved")}</p> : null}
            </div>
          ) : null}
        </fieldset>
      </form>
      {admin && configured ? (
        <SettingGroup description={t("emailSettings.tokenHelp")} title={t("emailSettings.capture")}>
          {captureToken ? (
            <div className="ph-no-capture flex flex-col gap-5 p-5">
              <div className="flex flex-col gap-1.5">
                <label className="text-sm font-medium" htmlFor="email-capture-token">{t("emailSettings.token")}</label>
                <Input id="email-capture-token" className="font-mono" readOnly value={captureToken} />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-sm font-medium" htmlFor="email-capture-snippet">{t("emailSettings.snippet")}</label>
                <Textarea id="email-capture-snippet" readOnly spellCheck={false} className="font-mono text-sm" value={createLmcFormSnippet(window.location.origin, captureToken)} />
                <p className="text-sm text-muted-foreground">{t("emailSettings.snippetHelp")}</p>
              </div>
            </div>
          ) : null}
          <div className="flex flex-col items-start gap-4 p-5">
            <label className="flex items-start gap-2 text-sm">
              <input className="mt-0.5 size-4 shrink-0 accent-primary" type="checkbox" checked={confirmRotate} onChange={(event) => setConfirmRotate(event.target.checked)} />
              {t("emailSettings.rotateWarning")}
            </label>
            <Button disabled={!confirmRotate || save.isPending} loading={rotate.isPending} loadingLabel={t("saving")} onClick={() => rotate.mutate()} variant="outline">{t("emailSettings.rotate")}</Button>
            {rotate.isError ? <p className="text-sm text-destructive" role="alert">{t("emailSettings.rotateFailed")}</p> : null}
          </div>
        </SettingGroup>
      ) : null}
    </div>
  );
}

function Aliases({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string[];
  onChange: (aliases: string[]) => void;
}) {
  const { t } = useTranslation("lmc");
  const [text, setText] = useState(value.join(", "));
  return (
    <div className="flex flex-col gap-1.5">
      <label
        htmlFor={`aliases-${id}`}
        className="text-sm text-muted-foreground"
      >
        {t("emailSettings.aliases")}
      </label>
      <Input
        id={`aliases-${id}`}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          onChange(split(event.target.value));
        }}
      />
    </div>
  );
}
