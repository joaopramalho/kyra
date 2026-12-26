"use client";

import { getCoreRowModel, getPaginationRowModel, useReactTable, type PaginationState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useSetupAction } from "@/lib/use-setup-action";
import { selectActiveBusiness } from "@/lib/active-business";
import { requestJson } from "@/lib/request-json";
import { DataTablePagination } from "./data-table/pagination";
import { EntryList, EntryRow, EntryToolbar } from "./entry-list";
import { EmptyState, LoadError } from "./load-error";
import { TableCardSkeleton } from "./loading-skeletons";
import { PageSurface } from "./page-surface";
import { SettingGroup, SettingRow } from "./setting-row";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "./ui/field";
import { Input } from "./ui/input";
import { NativeSelect, NativeSelectOption } from "./ui/native-select";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";

type Business = { businessId: string; name: string; active: boolean; role: string };
type IntakeRequirement = "required" | "optional" | "disabled";
type ServiceType = "onsite" | "remote" | "in_office" | "unspecified";
type Service = { id: string; name: string; slug: string; durationMinutes: number; description: string | null; active: boolean; createdAt: string; intakePolicy?: { serviceType: ServiceType; fields: { serviceAddress?: IntakeRequirement; postalCode?: IntakeRequirement; issueDescription?: IntakeRequirement; urgency?: IntakeRequirement; equipmentDetails?: IntakeRequirement; propertyType?: IntakeRequirement; workScope?: IntakeRequirement; customerName?: IntakeRequirement }; serviceArea?: { allowedCities?: string[]; allowedPostalCodes?: string[] } } | null };
type Catalog = { services: Service[]; receptionistProfile?: { intakePolicy?: { serviceType: ServiceType; fields: Record<string, IntakeRequirement> } | null } | null };
type ServiceValues = { name: string; description: string; durationMinutes: string; active: boolean; serviceType: ServiceType; customerName: IntakeRequirement; serviceAddress: IntakeRequirement; postalCode: IntakeRequirement; issueDescription: IntakeRequirement; equipmentDetails: IntakeRequirement; allowedCities: string; allowedPostalCodes: string };

const emptyValues: ServiceValues = { name: "", description: "", durationMinutes: "30", active: true, serviceType: "unspecified", customerName: "optional", serviceAddress: "disabled", postalCode: "disabled", issueDescription: "optional", equipmentDetails: "optional", allowedCities: "", allowedPostalCodes: "" };

function serviceSlug(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "") || "service";
}

export function LiveServicesSurface() {
  const { t } = useTranslation("agent");
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 });
  const [editingService, setEditingService] = useState<Service | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [businessIntake, setBusinessIntake] = useState<{ serviceType: ServiceType; serviceAddress: IntakeRequirement; postalCode: IntakeRequirement; issueDescription: IntakeRequirement; equipmentDetails: IntakeRequirement }>({ serviceType: "unspecified", serviceAddress: "disabled", postalCode: "disabled", issueDescription: "optional", equipmentDetails: "optional" });
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const canManage = business ? ["business_owner", "business_admin"].includes(business.role) : false;
  useSetupAction(canManage, useCallback((action: string) => { if (action !== "service") return false; setEditingService(null); setEditorOpen(true); return true; }, []));
  const catalog = useQuery({ queryKey: ["catalog", business?.businessId], enabled: Boolean(business), queryFn: () => requestJson<Catalog>(`/api/catalog?businessId=${encodeURIComponent(business!.businessId)}&limit=100`) });
  const invalidate = async () => { await queryClient.invalidateQueries({ queryKey: ["catalog", business?.businessId] }); };
  useEffect(() => { const policy = catalog.data?.receptionistProfile?.intakePolicy; if (policy) setBusinessIntake({ serviceType: policy.serviceType, serviceAddress: policy.fields.serviceAddress ?? "disabled", postalCode: policy.fields.postalCode ?? "disabled", issueDescription: policy.fields.issueDescription ?? "optional", equipmentDetails: policy.fields.equipmentDetails ?? "optional" }); }, [catalog.data]);
  const failed = () => toast.error(t("actions.saveFailed"));
  const saveBusinessIntake = useMutation({ mutationFn: () => requestJson("/api/catalog?businessId=" + encodeURIComponent(business!.businessId), { method: "PATCH", body: JSON.stringify({ intakePolicy: { serviceType: businessIntake.serviceType, fields: { serviceAddress: businessIntake.serviceAddress, postalCode: businessIntake.postalCode, issueDescription: businessIntake.issueDescription, equipmentDetails: businessIntake.equipmentDetails } } }) }), onSuccess: async () => { toast.success(t("actions.saved")); await invalidate(); }, onError: failed });
  const saveService = useMutation({
    mutationFn: ({ service, values }: { service: Service | null; values: ServiceValues }) => {
      const allowedCities = values.allowedCities.split(",").map((value) => value.trim()).filter(Boolean);
      const allowedPostalCodes = values.allowedPostalCodes.split(",").map((value) => value.trim()).filter(Boolean);
      const payload = { name: values.name.trim(), slug: service?.slug ?? serviceSlug(values.name), durationMinutes: Number(values.durationMinutes), description: values.description.trim() || null, active: values.active, intakePolicy: { serviceType: values.serviceType, fields: { customerName: values.customerName, serviceAddress: values.serviceAddress, postalCode: values.postalCode, issueDescription: values.issueDescription, equipmentDetails: values.equipmentDetails }, ...(allowedCities.length || allowedPostalCodes.length ? { serviceArea: { ...(allowedCities.length ? { allowedCities } : {}), ...(allowedPostalCodes.length ? { allowedPostalCodes } : {}) } } : {}) } };
      return service
        ? requestJson(`/api/catalog/${encodeURIComponent(service.id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify(payload) })
        : requestJson("/api/catalog", { method: "POST", body: JSON.stringify({ businessId: business!.businessId, ...payload }) });
    },
    onSuccess: async () => { toast.success(t("actions.saved")); await invalidate(); },
    onError: failed,
  });
  const toggleService = useMutation({ mutationFn: (service: Service) => requestJson(`/api/catalog/${encodeURIComponent(service.id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify({ active: !service.active }) }), onSuccess: invalidate, onError: failed });
  const services = useMemo(() => {
    const query = search.trim().toLowerCase();
    const rows = catalog.data?.services ?? [];
    return query ? rows.filter((service) => `${service.name} ${service.description ?? ""} ${service.durationMinutes}`.toLowerCase().includes(query)) : rows;
  }, [catalog.data, search]);
  const table = useReactTable({ data: services, columns: [], getCoreRowModel: getCoreRowModel(), getPaginationRowModel: getPaginationRowModel(), onPaginationChange: setPagination, state: { pagination } });
  const pageRows = table.getRowModel().rows.map((row) => row.original);

  useEffect(() => { setPagination((current) => ({ ...current, pageIndex: 0 })); }, [search]);

  if (businesses.isError || catalog.isError) return <LoadError onRetry={() => void (businesses.isError ? businesses : catalog).refetch()} retrying={businesses.isFetching || catalog.isFetching} title={t("sections.services.unavailable")} />;
  if (businesses.isLoading || catalog.isLoading) return <TableCardSkeleton columns={2} />;
  if (!business) return <p className="text-sm text-muted-foreground">{t("empty.description")}</p>;

  const total = catalog.data?.services.length ?? 0;
  const addButton = canManage ? <Button onClick={() => { setEditingService(null); setEditorOpen(true); }}><Plus data-icon="inline-start" />{t("sections.services.addKnowledge")}</Button> : null;

  return <PageSurface description="" title=""><div className="flex w-full flex-col gap-6">
    {total ? <EntryToolbar action={addButton} onSearch={setSearch} placeholder={t("sections.services.search")} search={search} showSearch={total > 5} /> : null}
    {!total ? <EmptyState action={addButton} title={t("sections.services.emptyState")}>{t("sections.services.emptyHint")}</EmptyState> : !pageRows.length ? <EmptyState title={t("table.empty")} /> : <>
      <EntryList label={t("sections.services.title")}>{pageRows.map((service) => <EntryRow
        badge={service.active ? null : <Badge variant="outline">{t("sections.services.notBookable")}</Badge>}
        detail={<>{t("sections.services.durationValue", { count: service.durationMinutes })}{service.description ? <span className="block">{service.description}</span> : null}</>}
        key={service.id}
        menu={canManage ? <DropdownMenu><DropdownMenuTrigger render={<Button aria-label={t("actions.moreOptions")} size="icon-sm" variant="ghost"><MoreHorizontal /></Button>} /><DropdownMenuContent align="end"><DropdownMenuItem onClick={() => { setEditingService(service); setEditorOpen(true); }}>{t("sections.services.editKnowledge")}</DropdownMenuItem><DropdownMenuItem onClick={() => toggleService.mutate(service)}>{service.active ? t("actions.disable") : t("actions.enable")}</DropdownMenuItem></DropdownMenuContent></DropdownMenu> : null}
        onOpen={canManage ? () => { setEditingService(service); setEditorOpen(true); } : undefined}
        title={service.name}
      />)}</EntryList>
      {services.length > 10 ? <DataTablePagination labels={{ rowsPerPage: t("pagination.rowsPerPage"), pageOf: (page, pages) => t("pagination.pageOf", { page, total: pages }), firstPage: t("pagination.firstPage"), previousPage: t("pagination.previousPage"), nextPage: t("pagination.nextPage"), lastPage: t("pagination.lastPage"), goToPage: (page) => t("pagination.goToPage", { page }) }} table={table} /> : null}
    </>}
    {canManage ? <form className="mt-4" onSubmit={(event) => { event.preventDefault(); saveBusinessIntake.mutate(); }}><SettingGroup description={t("intake.description")} title={t("intake.title")}>
      <SettingRow htmlFor="intake-service-type" label={t("intake.serviceType")}><ServiceTypeSelect id="intake-service-type" onChange={(serviceType) => setBusinessIntake((value) => ({ ...value, serviceType }))} value={businessIntake.serviceType} /></SettingRow>
      {(["serviceAddress", "postalCode", "issueDescription", "equipmentDetails"] as const).map((key) => <SettingRow htmlFor={`intake-${key}`} key={key} label={t(`intake.fields.${key}`)}><RequirementSelect id={`intake-${key}`} onChange={(requirement) => setBusinessIntake((value) => ({ ...value, [key]: requirement }))} value={businessIntake[key]} /></SettingRow>)}
      <div className="p-5"><Button loading={saveBusinessIntake.isPending} loadingLabel={t("actions.saving")} type="submit">{t("intake.save")}</Button></div>
    </SettingGroup></form> : null}
    <ServiceEditor businessIntake={businessIntake} editing={editingService} onOpenChange={(open) => { setEditorOpen(open); if (!open) setEditingService(null); }} open={editorOpen} pending={saveService.isPending} save={async (values) => { try { await saveService.mutateAsync({ service: editingService, values }); } catch { return; } setEditorOpen(false); setEditingService(null); }} />
  </div></PageSurface>;
}

function ServiceTypeSelect({ id, onChange, value }: { id: string; onChange: (value: ServiceType) => void; value: ServiceType }) {
  const { t } = useTranslation("agent");
  return <NativeSelect className="w-full sm:w-56" id={id} onChange={(event) => onChange(event.target.value as ServiceType)} value={value}>{(["onsite", "in_office", "remote", "unspecified"] as const).map((option) => <NativeSelectOption key={option} value={option}>{t(`intake.serviceTypes.${option}`)}</NativeSelectOption>)}</NativeSelect>;
}

function RequirementSelect({ id, onChange, value }: { id: string; onChange: (value: IntakeRequirement) => void; value: IntakeRequirement }) {
  const { t } = useTranslation("agent");
  return <NativeSelect className="w-full sm:w-56" id={id} onChange={(event) => onChange(event.target.value as IntakeRequirement)} value={value}>{(["required", "optional", "disabled"] as const).map((option) => <NativeSelectOption key={option} value={option}>{t(`intake.requirements.${option}`)}</NativeSelectOption>)}</NativeSelect>;
}

function ServiceEditor({ businessIntake, editing, onOpenChange, open, pending, save }: { businessIntake: Pick<ServiceValues, "serviceType" | "serviceAddress" | "postalCode" | "issueDescription" | "equipmentDetails">; editing: Service | null; onOpenChange: (open: boolean) => void; open: boolean; pending: boolean; save: (values: ServiceValues) => Promise<void> }) {
  const { t } = useTranslation("agent");
  const titleId = useId(); const durationId = useId(); const descriptionId = useId(); const activeId = useId();
  const [values, setValues] = useState<ServiceValues>(emptyValues);
  useEffect(() => {
    if (!open) return;
    // Without questions of its own, a service uses the business's. Saving must not switch those off.
    const base = { ...emptyValues, ...businessIntake };
    const fields = editing?.intakePolicy?.fields;
    setValues(editing ? {
      ...base, name: editing.name, description: editing.description ?? "", durationMinutes: String(editing.durationMinutes), active: editing.active,
      serviceType: editing.intakePolicy?.serviceType ?? base.serviceType, customerName: fields?.customerName ?? base.customerName,
      serviceAddress: fields?.serviceAddress ?? base.serviceAddress, postalCode: fields?.postalCode ?? base.postalCode,
      issueDescription: fields?.issueDescription ?? base.issueDescription, equipmentDetails: fields?.equipmentDetails ?? base.equipmentDetails,
      allowedCities: editing.intakePolicy?.serviceArea?.allowedCities?.join(", ") ?? "", allowedPostalCodes: editing.intakePolicy?.serviceArea?.allowedPostalCodes?.join(", ") ?? "",
    } : base);
  }, [businessIntake, editing, open]);
  return <Dialog onOpenChange={onOpenChange} open={open}>
    <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>{t(editing ? "sections.services.editKnowledge" : "sections.services.addKnowledge")}</DialogTitle><DialogDescription>{t(editing ? "sections.services.editKnowledgeDescription" : "sections.services.addKnowledgeDescription")}</DialogDescription></DialogHeader>
      <form className="flex flex-col gap-6" onSubmit={(event) => { event.preventDefault(); if (!pending && values.name.trim() && Number.isInteger(Number(values.durationMinutes)) && Number(values.durationMinutes) > 0) void save(values); }}>
        <FieldGroup>
          <Field><FieldContent><FieldLabel htmlFor={titleId}>{t("sections.services.fields.title.label")}</FieldLabel><FieldDescription>{t("sections.services.fields.title.hint")}</FieldDescription></FieldContent><Input id={titleId} onChange={(event) => setValues((current) => ({ ...current, name: event.target.value }))} placeholder={t("sections.services.fields.title.placeholder")} value={values.name} /></Field>
          <Field><FieldContent><FieldLabel htmlFor={durationId}>{t("sections.services.fields.duration.label")}</FieldLabel><FieldDescription>{t("sections.services.fields.duration.hint")}</FieldDescription></FieldContent><Input id={durationId} inputMode="numeric" min="1" step="1" onChange={(event) => setValues((current) => ({ ...current, durationMinutes: event.target.value }))} placeholder={t("sections.services.fields.duration.placeholder")} type="number" value={values.durationMinutes} /></Field>
          <Field><FieldContent><FieldLabel htmlFor={descriptionId}>{t("sections.services.fields.content.label")}</FieldLabel><FieldDescription>{t("sections.services.fields.content.hint")}</FieldDescription></FieldContent><Textarea className="min-h-24" id={descriptionId} onChange={(event) => setValues((current) => ({ ...current, description: event.target.value }))} placeholder={t("sections.services.fields.content.placeholder")} value={values.description} /></Field>
          <Field orientation="horizontal"><Switch aria-label={t("sections.services.fields.active.label")} checked={values.active} id={activeId} onCheckedChange={(active) => setValues((current) => ({ ...current, active }))} /><FieldContent><FieldLabel htmlFor={activeId}>{t("sections.services.fields.active.label")}</FieldLabel><FieldDescription>{t("sections.services.fields.active.hint")}</FieldDescription></FieldContent></Field>
        </FieldGroup>
        <details className="rounded-xl border border-border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{t("intake.editorTitle")}</summary>
          <FieldGroup className="gap-4 border-t border-border p-4">
            <Field><FieldLabel htmlFor={`${titleId}-type`}>{t("intake.serviceType")}</FieldLabel><ServiceTypeSelect id={`${titleId}-type`} onChange={(serviceType) => setValues((current) => ({ ...current, serviceType, serviceAddress: serviceType === "onsite" && current.serviceAddress === "disabled" ? "required" : current.serviceAddress }))} value={values.serviceType} /></Field>
            {(["customerName", "serviceAddress", "postalCode", "issueDescription", "equipmentDetails"] as const).map((key) => <Field key={key}><FieldLabel htmlFor={`${titleId}-${key}`}>{t(`intake.fields.${key}`)}</FieldLabel><RequirementSelect id={`${titleId}-${key}`} onChange={(requirement) => setValues((current) => ({ ...current, [key]: requirement }))} value={values[key]} /></Field>)}
            {(["allowedCities", "allowedPostalCodes"] as const).map((key) => <Field key={key}><FieldContent><FieldLabel htmlFor={`${titleId}-${key}`}>{t(`intake.area.${key}.label`)}</FieldLabel><FieldDescription>{t(`intake.area.${key}.hint`)}</FieldDescription></FieldContent><Input id={`${titleId}-${key}`} onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))} placeholder={t(`intake.area.${key}.placeholder`)} value={values[key]} /></Field>)}
          </FieldGroup>
        </details>
        <DialogFooter><Button className="w-full" disabled={pending} type="submit">{pending ? t("actions.saving") : t(editing ? "actions.saveChanges" : "actions.save")}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
