"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { ServiceIntakePolicy } from "@lobbystack/shared";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { requestJson } from "@/lib/request-json";
import { AddressFields, readAddress } from "./address-fields";
import { OpenTimePicker } from "./open-time-picker";

type Bookable = { timezone: string; services: Array<{ id: string; name: string; intakePolicy: ServiceIntakePolicy }> };

const FAILURES: Record<string, string> = {
  time_unavailable: "appointments.timeTaken",
  invalid_phone: "appointments.invalidPhone",
  missing_required_fields: "appointments.missingDetails",
  invalid_service_address: "appointments.locationSaveFailed",
  outside_service_area: "appointments.locationSaveFailed",
};

/** For the jobs the team takes themselves, so they are on the same calendar as the receptionist's. */
export function NewAppointmentDialog({ businessId, onSaved }: { businessId: string; onSaved: () => void }) {
  const { t } = useTranslation("common");
  const bookable = useQuery({ queryKey: ["bookable-services", businessId], queryFn: () => requestJson<Bookable>(`/api/appointments/openings?businessId=${encodeURIComponent(businessId)}`) });
  const services = bookable.data?.services ?? [];
  const [chosenService, setChosenService] = useState("");
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const service = services.find((item) => item.id === chosenService) ?? services[0];
  const fields = service?.intakePolicy.fields;
  const addressRequired = fields?.serviceAddress === "required" || fields?.postalCode === "required";
  const showAddress = fields !== undefined && (fields.serviceAddress !== "disabled" || addressRequired);
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{t("appointments.new")}</DialogTitle>
        <DialogDescription>{t("appointments.newHint")}</DialogDescription>
      </DialogHeader>
      {bookable.isError ? <p className="text-sm text-destructive" role="alert">{t("appointments.servicesFailed")}</p>
        : bookable.isLoading ? <Skeleton className="h-64 rounded-xl" />
        : !service ? <p className="text-sm text-muted-foreground">{t("appointments.noServices")}</p> : <form className="grid grid-cols-2 gap-4" onSubmit={async (event) => {
        event.preventDefault();
        if (!startsAt || !bookable.data) return;
        setSaving(true); setFailure(null);
        const form = new FormData(event.currentTarget);
        const address = showAddress ? readAddress(form) : undefined;
        const issueDescription = String(form.get("issueDescription") ?? "").trim();
        try {
          await requestJson(`/api/appointments?businessId=${encodeURIComponent(businessId)}`, { method: "POST", body: JSON.stringify({
            serviceId: service.id, startsAt, timezone: bookable.data.timezone,
            contactName: String(form.get("contactName") ?? "").trim(),
            contactPhone: String(form.get("contactPhone") ?? "").trim(),
            ...(address?.line1 ? { serviceLocation: address } : {}),
            ...(issueDescription ? { issueDescription } : {}),
          }) });
          onSaved();
        } catch (error) {
          setFailure(FAILURES[(error as { code?: string }).code ?? ""] ?? "appointments.createFailed");
        } finally { setSaving(false); }
      }}>
        <label className="col-span-2 flex flex-col gap-1.5 text-sm font-medium">
          {t("appointments.service")}
          <NativeSelect className="w-full font-normal" onChange={(event) => { setChosenService(event.target.value); setStartsAt(null); }} value={service.id}>
            {services.map((item) => <NativeSelectOption key={item.id} value={item.id}>{item.name}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <div className="col-span-2"><OpenTimePicker businessId={businessId} onChange={setStartsAt} target={{ serviceId: service.id }} timezone={bookable.data!.timezone} value={startsAt} /></div>
        <label className="col-span-2 flex flex-col gap-1.5 text-sm font-medium sm:col-span-1">
          {t("appointments.customerName")}
          <Input autoComplete="off" className="ph-mask font-normal" maxLength={160} name="contactName" required />
        </label>
        <label className="col-span-2 flex flex-col gap-1.5 text-sm font-medium sm:col-span-1">
          {t("appointments.customerPhone")}
          <Input autoComplete="off" className="ph-mask font-normal" inputMode="tel" maxLength={40} name="contactPhone" required type="tel" />
        </label>
        {showAddress ? <AddressFields required={addressRequired} /> : null}
        {fields?.issueDescription !== "disabled" ? (
          <label className="col-span-2 flex flex-col gap-1.5 text-sm font-medium">
            {t(fields?.issueDescription === "required" ? "appointments.problem" : "appointments.problemOptional")}
            <Textarea className="ph-mask font-normal" maxLength={2000} name="issueDescription" required={fields?.issueDescription === "required"} rows={2} />
          </label>
        ) : null}
        {failure ? <p className="col-span-2 text-sm text-destructive" role="alert">{t(failure)}</p> : null}
        <Button className="col-span-2 justify-self-end" disabled={!startsAt} loading={saving} loadingLabel={t("appointments.saving")} type="submit">{t("appointments.create")}</Button>
      </form>}
    </DialogContent>
  );
}
