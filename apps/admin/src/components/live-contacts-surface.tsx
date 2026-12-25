"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  getCoreRowModel,
  useReactTable,
  type PaginationState,
} from "@tanstack/react-table";
import { Ellipsis, RotateCcw, ShieldBan, ShieldCheck, ThumbsDown, Trash2, Trophy } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { DataTablePagination } from "@/components/data-table/pagination";
import { PageHeader } from "@/components/page-header";
import { ExportButton } from "@/components/export-button";
import { EmptyState, LoadError } from "@/components/load-error";
import { FilterTabs } from "@/components/filter-tabs";
import { useUrlState } from "@/lib/use-url-state";
import { SearchField } from "@/components/search-field";
import { LeadSources, LeadStatusBadge, type LeadStatus } from "@/components/lead-status";
import { PhoneLink } from "@/components/phone-link";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { describeCall } from "@/lib/call-outcome";
import { formatDateTime, formatRelativeTime } from "@/lib/locale";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { selectActiveBusiness } from "@/lib/active-business";
import type { LeadRow } from "../../../../packages/domain/src/server/leads";
import { useTelemetry } from "@/components/product-analytics";

type Business = { businessId: string; active: boolean; role: string };
type Contact = LeadRow;
type LeadList = { contacts: Contact[]; counts: Record<Exclude<LeadStatus, "removed"> | "all", number>; recent: { added: number; booked: number }; pagination: { total: number; hasNext: boolean } };
type LeadFilter = "all" | Exclude<LeadStatus, "lost" | "blocked" | "removed">;
const filters: LeadFilter[] = ["all", "needs_reply", "open", "booked", "won"];
type PendingBlock = { contact: Contact; nextBlocked: boolean };

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(result?.error ?? "Unable to load contacts.");
  }
  return await response.json() as T;
}

export function LiveContactsSurface() {
  const { i18n, t } = useTranslation("contacts");
  const { t: tCalls } = useTranslation("calls");
  const telemetry = useTelemetry();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<LeadFilter>("all");
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 });
  const [search, setSearch] = useUrlState("search", () => { setFilter("all"); setPagination((current) => ({ ...current, pageIndex: 0 })); });
  const [pendingBlock, setPendingBlock] = useState<PendingBlock | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Contact | null>(null);
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => getJson<{ businesses: Business[] }>("/api/businesses"),
  });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const refetchInterval = useLiveRefresh(business?.businessId, "contacts", "call.started call.completed message.upserted conversation.updated");
  const listUrl = (limit: number, offset: number) => `/api/contacts?businessId=${encodeURIComponent(business?.businessId ?? "")}&limit=${limit}&offset=${offset}&search=${encodeURIComponent(search.trim())}${filter === "all" ? "" : `&status=${filter}`}`;
  const contacts = useQuery({
    refetchInterval,
    placeholderData: keepPreviousData,
    queryKey: ["contacts", business?.businessId, search.trim(), filter, pagination.pageIndex, pagination.pageSize],
    queryFn: () => getJson<LeadList>(listUrl(pagination.pageSize, pagination.pageIndex * pagination.pageSize)),
    enabled: Boolean(business),
  });
  const updateBlock = useMutation({
    onError: () => toast.error(t("table.actions.blockFailed")),
    mutationFn: ({ contact, nextBlocked }: PendingBlock) => getJson(`/api/contacts/${encodeURIComponent(contact.id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify({ smsBlocked: nextBlocked }) }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] }),
  });
  const decide = useMutation({
    onError: () => toast.error(t("outcome.failed")),
    mutationFn: ({ contact, outcome }: { contact: Contact; outcome: "won" | "lost" | null }) => getJson(`/api/contacts/${encodeURIComponent(contact.id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify({ outcome }) }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] }),
  });
  const remove = useMutation({
    onError: error => toast.error(error instanceof Error ? error.message : t("table.actions.deleteFailed")),
    mutationFn: (contact: Contact) => getJson(`/api/contacts/${encodeURIComponent(contact.id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "DELETE" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["contacts", business?.businessId] }),
  });

  const rows = contacts.data?.contacts ?? [];
  const total = contacts.data?.pagination.total ?? 0;
  const canMutate = business ? ["business_owner", "business_admin"].includes(business.role) : false;
  const canDecide = canMutate || business?.role === "scheduler";

  useEffect(() => {
    if (!contacts.data) return;
    setPagination((current) => {
      const finalPage = Math.max(0, Math.ceil(total / current.pageSize) - 1);
      return current.pageIndex > finalPage ? { ...current, pageIndex: finalPage } : current;
    });
  }, [total, contacts.data]);

  const table = useReactTable({ columns: [], data: rows, getCoreRowModel: getCoreRowModel(), manualPagination: true, rowCount: total, onPaginationChange: setPagination, state: { pagination } });
  const searching = Boolean(search.trim());
  const recent = contacts.data?.recent;

  return (
    <div className="flex flex-1 flex-col gap-6">
      <PageHeader actions={business ? <ExportButton
        columns={[t("export.name"), t("export.phone"), t("export.email"), t("export.status"), t("export.calls"), t("export.visits"), t("export.firstContact"), t("export.lastContact")]}
        fileName={t("export.fileName")}
        loadPage={async (offset) => {
          const page = await getJson<LeadList>(listUrl(100, offset));
          const day = (value: string) => formatDateTime(value, i18n.language, { dateStyle: "short" });
          return { hasNext: page.pagination.hasNext, rows: page.contacts.map((contact) => [
            contact.name, contact.phone ? formatPhoneNumberDisplay(contact.phone, i18n.language) : null, contact.email, t(`status.${contact.status}`),
            contact.callCount, contact.appointmentCount, day(contact.createdAt), day(contact.lastInteractionAt),
          ]) };
        }}
      /> : null} description={recent?.added ? t("page.recent", { people: t("page.people", { count: recent.added }), booked: recent.booked.toLocaleString(i18n.language) }) : t("page.description")} title={t("page.title")} />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <SearchField label={t("page.searchPlaceholder")} onChange={(value) => { setSearch(value); setPagination((current) => ({ ...current, pageIndex: 0 })); }} value={search} />
        <FilterTabs
          label={t("filters.label")}
          onChange={(key) => { setFilter(key); setPagination((current) => ({ ...current, pageIndex: 0 })); }}
          options={filters.map((key) => ({ value: key, label: t(`filters.${key}`), count: key === "all" ? undefined : contacts.data?.counts[key], keepCount: key === "needs_reply" }))}
          value={filter}
        />
      </div>
      {businesses.isError || (contacts.isError && !contacts.data)
        ? <LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : contacts.refetch())} retrying={businesses.isFetching || contacts.isFetching} title={t("page.loadFailed")} />
        : !contacts.data ? <Skeleton className="h-96 rounded-xl" />
        : !rows.length ? searching
          ? <EmptyState action={<Button onClick={() => { setSearch(""); setFilter("all"); }} variant="outline">{t("filters.clear")}</Button>} title={t("table.empty")}>{t("table.emptySearchHint")}</EmptyState>
          : <EmptyState title={t(filter === "all" ? "table.emptyTitle" : `filters.empty.${filter}`)}>{filter === "all" ? t("table.emptyHint") : null}</EmptyState>
        : (
        <>
          <Surface className="divide-y overflow-hidden">
            {rows.map((contact) => {
              const phone = contact.phone ? formatPhoneNumberDisplay(contact.phone, i18n.language) : null;
              const wanted = (contact.lastCall && describeCall(contact.lastCall, i18n.language, tCalls)) || contact.lastEmailSubject;
              const decided = contact.status === "won" || contact.status === "lost";
              return (
                <div className="relative flex items-center gap-3 px-4 py-3.5 hover:bg-muted/60 sm:px-5" key={contact.id}>
                  <LeadSources sources={contact.sources} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Link
                        className="ph-mask min-w-0 truncate text-[15px] font-medium outline-none before:absolute before:inset-0 focus-visible:before:ring-2 focus-visible:before:ring-ring focus-visible:before:ring-inset"
                        href={`/contacts/${contact.id}`}
                        onClick={() => { if (business) telemetry.track("web.contacts.contact_opened", { businessId: business.businessId, contactId: contact.id }); }}
                      >{contact.name ?? phone ?? t("table.unknownContact")}</Link>
                      <LeadStatusBadge status={contact.status} />
                    </div>
                    <div className="ph-no-capture flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                      {(phone && (!contact.name || contact.name === phone)) || (!phone && contact.email) ? null : <span className="tabular-nums">{phone ?? t("table.hiddenNumber")}</span>}
                      {contact.email ? <span className="min-w-0 truncate">{contact.email}</span> : null}
                    </div>
                    {wanted ? <p className="ph-mask mt-0.5 line-clamp-2 text-sm text-muted-foreground">{wanted}</p> : null}
                  </div>
                  <div className="hidden shrink-0 text-end text-sm text-muted-foreground md:block">
                    {contact.callCount || contact.appointmentCount ? <p className="text-foreground">{t("table.activityLine", { calls: t("table.calls", { count: Number(contact.callCount) }), visits: t("table.visits", { count: Number(contact.appointmentCount) }) })}</p> : null}
                    <p>{t("table.lastSeen", { time: formatRelativeTime(contact.lastInteractionAt, i18n.language) })}</p>
                  </div>
                  <div className="relative flex shrink-0 items-center gap-1" data-slot="data-table-row-actions">
                    {contact.phone ? <PhoneLink aria-label={t("table.actions.call", { name: contact.name ?? phone })} phone={contact.phone} size="icon-lg" variant="ghost" /> : <span aria-hidden="true" className="size-10" />}
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button aria-label={t("table.actions.moreOptions")} size="icon-lg" variant="ghost" />}><Ellipsis /></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-48">
                        {contact.status === "blocked" ? null : <>
                          {contact.status === "won" ? null : <DropdownMenuItem disabled={!canDecide} onClick={() => decide.mutate({ contact, outcome: "won" })}><Trophy />{t("outcome.markWon")}</DropdownMenuItem>}
                          {contact.status === "lost" ? null : <DropdownMenuItem disabled={!canDecide} onClick={() => decide.mutate({ contact, outcome: "lost" })}><ThumbsDown />{t("outcome.markLost")}</DropdownMenuItem>}
                          {decided ? <DropdownMenuItem disabled={!canDecide} onClick={() => decide.mutate({ contact, outcome: null })}><RotateCcw />{t("outcome.reopen")}</DropdownMenuItem> : null}
                          <DropdownMenuSeparator />
                        </>}
                        <DropdownMenuItem disabled={!canMutate} onClick={() => setPendingBlock({ contact, nextBlocked: !contact.operatorBlockedAt })}>{contact.operatorBlockedAt ? <ShieldCheck /> : <ShieldBan />}{contact.operatorBlockedAt ? t("table.actions.unblockContact") : t("table.actions.blockContact")}</DropdownMenuItem>
                        <DropdownMenuItem disabled={!canMutate} onClick={() => setPendingDelete(contact)} variant="destructive"><Trash2 />{t("table.actions.deleteContact")}</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              );
            })}
          </Surface>
          <DataTablePagination labels={{ rowsPerPage: t("pagination.rowsPerPage"), pageOf: (page, total) => t("pagination.pageOf", { page, total }), firstPage: t("pagination.firstPage"), previousPage: t("pagination.previousPage"), nextPage: t("pagination.nextPage"), lastPage: t("pagination.lastPage"), goToPage: (page) => t("pagination.goToPage", { page }) }} table={table} />
        </>
      )}
      <ConfirmActionDialog
        cancelLabel={t("table.actions.blockCancel")}
        confirmLabel={pendingBlock?.nextBlocked ? t("table.actions.blockConfirm") : t("table.actions.unblockConfirm")}
        confirmVariant={pendingBlock?.nextBlocked ? "destructive" : "default"}
        description={pendingBlock?.nextBlocked ? t("table.actions.blockDescription") : t("table.actions.unblockDescription")}
        onConfirm={async () => { if (pendingBlock) await updateBlock.mutateAsync(pendingBlock); }}
        onOpenChange={(open) => { if (!open && !updateBlock.isPending) setPendingBlock(null); }}
        open={Boolean(pendingBlock)}
        pending={updateBlock.isPending}
        title={pendingBlock?.nextBlocked ? t("table.actions.blockTitle") : t("table.actions.unblockTitle")}
      />
      <ConfirmDeleteDialog cancelLabel={t("table.actions.deleteCancel")} confirmLabel={t("table.actions.deleteConfirm")} description={t("table.actions.deleteDescription")} onConfirm={async () => { if (pendingDelete) await remove.mutateAsync(pendingDelete); }} onOpenChange={(open) => { if (!open && !remove.isPending) setPendingDelete(null); }} open={Boolean(pendingDelete)} pending={remove.isPending} title={t("table.actions.deleteTitle")} />
    </div>
  );
}
