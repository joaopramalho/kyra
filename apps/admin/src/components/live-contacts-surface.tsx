"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  getCoreRowModel,
  useReactTable,
  type PaginationState,
} from "@tanstack/react-table";
import { Ellipsis, ShieldBan, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { DataTablePagination } from "@/components/data-table/pagination";
import { PageHeader } from "@/components/page-header";
import { EmptyState, LoadError } from "@/components/load-error";
import { SearchField } from "@/components/search-field";
import { PhoneLink } from "@/components/phone-link";
import { Skeleton } from "@/components/ui/skeleton";
import { Surface } from "@/components/ui/surface";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatRelativeTime } from "@/lib/locale";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { selectActiveBusiness } from "@/lib/active-business";
import { useTelemetry } from "@/components/product-analytics";

type Business = { businessId: string; active: boolean; role: string };
type Contact = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  operatorBlockedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastInteractionAt?: string;
  callCount: number;
  messageCount: number;
  appointmentCount: number;
};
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
  const telemetry = useTelemetry();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 });
  const [pendingBlock, setPendingBlock] = useState<PendingBlock | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Contact | null>(null);
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => getJson<{ businesses: Business[] }>("/api/businesses"),
  });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const refetchInterval = useLiveRefresh(business?.businessId, "contacts", "call.completed message.upserted conversation.updated");
  const contacts = useQuery({
    refetchInterval,
    placeholderData: keepPreviousData,
    queryKey: ["contacts", business?.businessId, search.trim(), pagination.pageIndex, pagination.pageSize],
    queryFn: () => getJson<{ contacts: Contact[]; pagination: { total: number } }>(`/api/contacts?businessId=${encodeURIComponent(business!.businessId)}&limit=${pagination.pageSize}&offset=${pagination.pageIndex * pagination.pageSize}&search=${encodeURIComponent(search.trim())}`),
    enabled: Boolean(business),
  });
  const updateBlock = useMutation({
    onError: () => toast.error(t("table.actions.blockFailed")),
    mutationFn: ({ contact, nextBlocked }: PendingBlock) => getJson(`/api/contacts/${encodeURIComponent(contact.id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify({ smsBlocked: nextBlocked }) }),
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

  useEffect(() => {
    if (!contacts.data) return;
    setPagination((current) => {
      const finalPage = Math.max(0, Math.ceil(total / current.pageSize) - 1);
      return current.pageIndex > finalPage ? { ...current, pageIndex: finalPage } : current;
    });
  }, [total, contacts.data]);

  const table = useReactTable({ columns: [], data: rows, getCoreRowModel: getCoreRowModel(), manualPagination: true, rowCount: total, onPaginationChange: setPagination, state: { pagination } });
  const searching = Boolean(search.trim());

  return (
    <div className="flex flex-1 flex-col gap-6">
      <PageHeader description={t("page.description")} title={t("page.title")} />
      <SearchField label={t("page.searchPlaceholder")} onChange={(value) => { setSearch(value); setPagination((current) => ({ ...current, pageIndex: 0 })); }} value={search} />
      {businesses.isError || (contacts.isError && !contacts.data)
        ? <LoadError onRetry={() => void (businesses.isError ? businesses.refetch() : contacts.refetch())} retrying={businesses.isFetching || contacts.isFetching} title={t("page.loadFailed")} />
        : !contacts.data ? <Skeleton className="h-96 rounded-xl" />
        : !rows.length ? <EmptyState title={t(searching ? "table.empty" : "table.emptyTitle")}>{t(searching ? "table.emptySearchHint" : "table.emptyHint")}</EmptyState>
        : (
        <>
          <Surface className="divide-y overflow-hidden">
            {rows.map((contact) => {
              const phone = contact.phone ? formatPhoneNumberDisplay(contact.phone, i18n.language) : null;
              return (
                <div className="relative flex items-center gap-3 px-4 py-3.5 hover:bg-muted/60 sm:gap-6 sm:px-5" key={contact.id}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Link
                        className="ph-mask min-w-0 truncate text-[15px] font-medium outline-none before:absolute before:inset-0 focus-visible:before:ring-2 focus-visible:before:ring-ring focus-visible:before:ring-inset"
                        href={`/contacts/${contact.id}`}
                        onClick={() => { if (business) telemetry.track("web.contacts.contact_opened", { businessId: business.businessId, contactId: contact.id }); }}
                      >{contact.name ?? phone ?? t("table.unknownContact")}</Link>
                      {contact.operatorBlockedAt ? <Badge variant="destructive">{t("table.status.blocked")}</Badge> : null}
                    </div>
                    <div className="ph-no-capture flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                      {phone && (!contact.name || contact.name === phone) ? null : <span className="tabular-nums">{phone ?? t("table.hiddenNumber")}</span>}
                      {contact.email ? <span className="min-w-0 truncate">{contact.email}</span> : null}
                    </div>
                  </div>
                  <div className="hidden shrink-0 text-end text-sm text-muted-foreground md:block">
                    <p className="text-foreground">{t("table.activityLine", { calls: t("table.calls", { count: Number(contact.callCount) }), visits: t("table.visits", { count: Number(contact.appointmentCount) }) })}</p>
                    <p>{t("table.lastSeen", { time: formatRelativeTime(contact.lastInteractionAt ?? contact.updatedAt, i18n.language) })}</p>
                  </div>
                  <div className="relative flex shrink-0 items-center gap-1" data-slot="data-table-row-actions">
                    {contact.phone ? <PhoneLink aria-label={t("table.actions.call", { name: contact.name ?? phone })} phone={contact.phone} size="icon-lg" variant="ghost" /> : <span aria-hidden="true" className="size-10" />}
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button aria-label={t("table.actions.moreOptions")} size="icon-lg" variant="ghost" />}><Ellipsis /></DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-48">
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
