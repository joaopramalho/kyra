"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

type Setup = {
  tenantId: string;
  connection: {
    id: string;
    externalAccountId: string;
    selectedCalendarId: string | null;
    status: string;
    lastSyncedAt: string | null;
  } | null;
  calendars: Array<{ id: string; summary: string; accessRole?: string; selected: boolean }>;
  discoveryError: string | null;
};

export function ManagedOwnerSetup() {
  const router = useRouter();
  const { t } = useTranslation("onboarding");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [calendarId, setCalendarId] = useState("");
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<"load" | "connect" | "save" | null>(null);

  const load = useCallback(async (showPending = true) => {
    if (showPending) setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/lmc/setup/calendar", { cache: "no-store", credentials: "include" });
      if (response.status === 404) {
        router.replace("/");
        router.refresh();
        return;
      }
      const body = await response.json().catch(() => null) as Setup | { error?: string } | null;
      if (!response.ok || !body || !("tenantId" in body)) {
        setError("load");
      } else {
        setSetup(body);
        const storedCalendarId = body.connection?.selectedCalendarId ?? body.calendars.find((item) => item.selected)?.id ?? "";
        setCalendarId((current) => showPending || !current ? storedCalendarId : current);
      }
    } catch {
      setError("load");
    } finally {
      if (showPending) setPending(false);
    }
  }, [router]);

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(false), 10_000);
    return () => window.clearInterval(interval);
  }, [load]);

  async function connect() {
    if (!setup) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/calendar/google/start?businessId=${encodeURIComponent(setup.tenantId)}`);
      const body = await response.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!response.ok || !body?.url) {
        setError("connect");
        setPending(false);
        return;
      }
      window.location.assign(body.url);
    } catch {
      setError("connect");
      setPending(false);
    }
  }

  async function select() {
    if (!setup?.connection || !calendarId) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/lmc/setup/calendar", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ connectionId: setup.connection.id, calendarId }),
      });
      if (!response.ok) {
        setError("save");
        setPending(false);
        return;
      }
      await load();
    } catch {
      setError("save");
      setPending(false);
    }
  }

  if (!setup && pending) {
    return <p className="mt-8 flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden="true" className="size-4 animate-spin" />{t("ownerSetup.loading")}</p>;
  }

  const connection = setup?.connection ?? null;
  const selectedCalendarId = connection?.selectedCalendarId ?? null;
  const calendarComplete = Boolean(selectedCalendarId && connection?.status === "connected" && connection.lastSyncedAt);
  const calendarSyncing = Boolean(selectedCalendarId && !calendarComplete);
  const unchangedSelection = Boolean(selectedCalendarId && calendarId === selectedCalendarId);
  const writable = setup?.calendars.filter((item) => ["owner", "writer"].includes(item.accessRole ?? "")) ?? [];

  return (
    <div className="mt-8 flex flex-col gap-6">
      {calendarComplete ? (
        <div className="flex gap-3 rounded-xl bg-success-soft p-4" role="status">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
          <div><p className="font-medium">{t("ownerSetup.doneTitle")}</p><p className="mt-1 text-sm leading-6">{t("ownerSetup.doneBody")}</p></div>
        </div>
      ) : calendarSyncing ? (
        <div className="flex gap-3 rounded-xl bg-muted p-4" role="status">
          <LoaderCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 animate-spin" />
          <div><p className="font-medium">{t("ownerSetup.syncingTitle")}</p><p className="mt-1 text-sm leading-6 text-muted-foreground">{t("ownerSetup.syncingBody")}</p></div>
        </div>
      ) : null}

      {connection ? (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t("ownerSetup.connectedAs", { account: connection.externalAccountId })}</p>
          {writable.length ? (
            <div className="flex flex-col gap-2">
              <label className="text-sm font-medium" htmlFor="owner-calendar">{t("ownerSetup.calendarLabel")}</label>
              <div className="flex flex-col gap-3 sm:flex-row">
                <NativeSelect className="w-full" id="owner-calendar" onChange={(event) => setCalendarId(event.target.value)} value={calendarId}>
                  <NativeSelectOption value="">{t("ownerSetup.calendarPlaceholder")}</NativeSelectOption>
                  {writable.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.summary}</NativeSelectOption>)}
                </NativeSelect>
                <Button disabled={pending || !calendarId || unchangedSelection} onClick={() => void select()} type="button">{t(unchangedSelection ? "ownerSetup.saved" : "ownerSetup.save")}</Button>
              </div>
            </div>
          ) : <p className="text-sm">{t("ownerSetup.noCalendars")}</p>}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Button className="self-start" disabled={pending || !setup} onClick={() => void connect()} size="lg" type="button">{t("ownerSetup.connect")}</Button>
          <p className="text-sm text-muted-foreground">{t("ownerSetup.privacy")}</p>
        </div>
      )}

      {error ? <p className="text-sm text-destructive" role="alert">{t(`ownerSetup.errors.${error}`)}</p> : null}
      <div className="flex flex-wrap gap-2 border-t border-border pt-4">
        <Button disabled={pending} onClick={() => void load()} size="sm" type="button" variant="ghost"><RefreshCw data-icon="inline-start" />{t("ownerSetup.check")}</Button>
        {connection ? <Button disabled={pending} onClick={() => void connect()} size="sm" type="button" variant="ghost">{t("ownerSetup.reconnect")}</Button> : null}
      </div>
    </div>
  );
}
