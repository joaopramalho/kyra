"use client";

import { getCoreRowModel, getPaginationRowModel, useReactTable, type PaginationState } from "@tanstack/react-table";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FileText, Globe, MoreHorizontal, Pause, Play, Plus, Text, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useSetupAction } from "@/lib/use-setup-action";
import { selectActiveBusiness } from "@/lib/active-business";
import { useTelemetry } from "@/components/product-analytics";
import { requestJson } from "@/lib/request-json";
import { UploadKnowledgeDocumentSheet } from "./upload-knowledge-document-sheet";
import { AddKnowledgeSheet } from "./add-knowledge-sheet";
import { ImportWebsiteKnowledgeSheet } from "./import-website-knowledge-sheet";
import { ConfirmDeleteDialog } from "./confirm-delete-dialog";
import { DataTablePagination } from "./data-table/pagination";
import { EntryList, EntryRow, EntryToolbar } from "./entry-list";
import { EmptyState, LoadError } from "./load-error";
import { TableCardSkeleton } from "./loading-skeletons";
import { PageSurface } from "./page-surface";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Skeleton } from "./ui/skeleton";
import { Progress } from "./ui/progress";
import { Textarea } from "./ui/textarea";

type Business = { businessId: string; name: string; active: boolean; role: string };
export type WebsiteImport = { crawlFinishedCount?: number | null; crawlTotalCount?: number | null; documentCount?: number; id: string; status: string; websiteUrl: string; importedCount: number; indexedCount: number };
type Document = { websiteImport?: WebsiteImport | null; revision?: number; active?: boolean; textContent?: string; id: string; title: string; sourceType: string; sourceUrl: string | null; storageObjectId: string | null; status: string; error?: string | null; processingProgress: number | null; createdAt: string; updatedAt: string };
type Snippet = { tags?: string[]; id: string; title: string; content: string; active: boolean; priority: number; createdAt: string };
type Row = ({ entryType: "document" } & Document) | ({ entryType: "snippet" } & Snippet);

function stripHtmlTags(value: string): string {
  // Remove tags repeatedly until the text stops changing so nested or
  // recombined tag markers cannot survive a single pass.
  let previous: string;
  let current = value;
  do {
    previous = current;
    current = current.replace(/<[^>\s]+>/gu, "");
  } while (current !== previous);
  return current;
}

function previewText(value: string): string {
  const withoutImages = value.replace(/!\[([^\]]*?)\]\((?:[^)\s]+(?:\s+["'][^"']*["'])?)\)/gu, "$1");
  const withoutLinks = withoutImages.replace(/\[([^\]]+)\]\((?:[^)\n]+)\)/gu, "$1");
  return stripHtmlTags(withoutLinks).replace(/\s+/gu, " ").trim();
}

function isImportRow(row: Row): row is Document & { entryType: "document"; websiteImport: WebsiteImport } {
  return row.entryType === "document" && Boolean(row.websiteImport && row.websiteImport.status !== "completed");
}

function importTitle(url: string): string {
  try { const parsed = new URL(url); return parsed.hostname.replace(/^www\./u, "") + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "")); } catch { return url; }
}

export function websiteImportProgress(job: WebsiteImport): number {
  if (job.status === "queued") return 8;
  if (job.status === "failed") return 100;
  const progress = job.crawlTotalCount && typeof job.crawlFinishedCount === "number" ? Math.round(job.crawlFinishedCount / job.crawlTotalCount * 100) : job.status === "indexing" ? 72 : 12;
  return Math.max(job.status === "indexing" ? 72 : 8, Math.min(99, progress));
}

async function checksum(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export function LiveKnowledgeSurface() {
  const { t } = useTranslation("agent");
  const telemetry = useTelemetry();
  const queryClient = useQueryClient();
  const [openActionId, setOpenActionId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 });
  const [form, setForm] = useState<"text" | "website" | "upload" | null>(null);
  const [editingSnippet, setEditingSnippet] = useState<Snippet | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<Row | null>(null);
  const [viewingDocument, setViewingDocument] = useState<Document | null>(null);
  const businesses = useQuery({ queryKey: ["businesses"], queryFn: () => requestJson<{ businesses: Business[] }>("/api/businesses") });
  const business = selectActiveBusiness(businesses.data?.businesses);
  const canManage = business ? ["business_owner", "business_admin"].includes(business.role) : false;
  useSetupAction(canManage, useCallback((action: string) => { if (!["upload", "website", "text"].includes(action)) return false; setEditingSnippet(null); setForm(action as "upload" | "website" | "text"); return true; }, []));
  const documents = useQuery({ queryKey: ["knowledge", business?.businessId], enabled: Boolean(business), queryFn: () => requestJson<{ documents: Document[] }>(`/api/knowledge?businessId=${encodeURIComponent(business!.businessId)}`), refetchInterval: query => query.state.data?.documents.some(document => ["pending", "processing"].includes(document.status)) ? 1500 : false });
  const [importProgress, setImportProgress] = useState<Record<string, number>>({});
  useEffect(() => {
    setImportProgress(previous => {
      const next: Record<string, number> = {};
      for (const document of documents.data?.documents ?? []) if (document.websiteImport) {
        const key = `${document.websiteImport.id}:${document.revision ?? 0}`;
        next[key] = Math.max(previous[key] ?? 0, websiteImportProgress(document.websiteImport));
      }
      return next;
    });
  }, [documents.data]);
  const snippets = useQuery({ queryKey: ["knowledge-snippets", business?.businessId], enabled: Boolean(business), queryFn: () => requestJson<{ snippets: Snippet[] }>(`/api/knowledge/snippets?businessId=${encodeURIComponent(business!.businessId)}`) });
  const invalidate = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["knowledge", business?.businessId] }), queryClient.invalidateQueries({ queryKey: ["knowledge-snippets", business?.businessId] }), queryClient.invalidateQueries({ queryKey: ["knowledge-content", business?.businessId] })]); };
  const addWebsite = useMutation({ mutationFn: (input: { title: string; sourceUrl: string }) => requestJson(`/api/knowledge?businessId=${encodeURIComponent(business!.businessId)}`, { method: "POST", body: JSON.stringify({ businessId: business!.businessId, sourceType: "website", ...input }) }), onSuccess: invalidate });
  const addSnippet = useMutation({ mutationFn: (input: { title: string; content: string; tags: string[]; priority: number; active: boolean }) => requestJson(`/api/knowledge/snippets?businessId=${encodeURIComponent(business!.businessId)}`, { method: "POST", body: JSON.stringify(input) }), onSuccess: invalidate });
  const updateSnippet = useMutation({ mutationFn: ({ id, ...input }: { id: string; title?: string; content?: string; tags?: string[]; priority?: number; active?: boolean }) => requestJson(`/api/knowledge/snippets/${encodeURIComponent(id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "PATCH", body: JSON.stringify(input) }), onSuccess: invalidate });
  const deleteSnippet = useMutation({ mutationFn: (id: string) => requestJson(`/api/knowledge/snippets/${encodeURIComponent(id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method: "DELETE" }), onSuccess: invalidate, onError: () => toast.error(t("actions.saveFailed")) });
  const documentAction = useMutation({ mutationFn: ({ id, method, action, active }: { id: string; method: "PATCH" | "DELETE"; action?: "retry" | "cancel"; active?: boolean }) => requestJson(`/api/knowledge/${encodeURIComponent(id)}?businessId=${encodeURIComponent(business!.businessId)}`, { method, ...(active !== undefined ? { body: JSON.stringify({ active }) } : action ? { body: JSON.stringify({ action }) } : {}) }), onSuccess: invalidate, onError: () => toast.error(t("actions.saveFailed")) });
  const currentDocument = documents.data?.documents.find(document => document.id === viewingDocument?.id) ?? viewingDocument;
  const documentContent = useQuery({ queryKey: ["knowledge-content", business?.businessId, viewingDocument?.id, currentDocument?.updatedAt], enabled: Boolean(business && viewingDocument), queryFn: () => requestJson<{ document: Document & { fileName?: string | null; contentLength?: number | null }; content: string }>(`/api/knowledge/${encodeURIComponent(viewingDocument!.id)}?businessId=${encodeURIComponent(business!.businessId)}`) });
  const uploadDocument = useMutation({ mutationFn: async ({ file, contentType, title, tags }: { file: File; contentType: string; title: string; tags: string[] }) => { const fileChecksum = await checksum(file); const created = await requestJson<{ objectId: string; url: string; headers?: Record<string, string> }>("/api/uploads", { method: "POST", body: JSON.stringify({ businessId: business!.businessId, purpose: "knowledge", fileName: file.name, contentType, length: file.size, checksum: fileChecksum }) }); const result = await fetch(created.url, { method: "PUT", ...(created.headers ? { headers: created.headers } : {}), body: file }); if (!result.ok) throw new Error(t("sections.knowledge.uploadValidation.uploadFailed")); await requestJson("/api/uploads", { method: "PUT", body: JSON.stringify({ businessId: business!.businessId, objectId: created.objectId, length: file.size, contentType, checksum: fileChecksum, title, tags }) }); }, onMutate: (variables) => { if (business) telemetry.track("web.knowledge.upload_started", { businessId: business.businessId, section: "knowledge", contentType: variables.contentType }); }, onSuccess: async (_data, variables) => { if (business) telemetry.track("web.knowledge.upload_completed", { businessId: business.businessId, section: "knowledge", contentType: variables.contentType }); await invalidate(); } });

  const rows = useMemo<Row[]>(() => [
    ...(documents.data?.documents ?? []).filter(document => !(document.websiteImport && ["completed", "cancelled"].includes(document.websiteImport.status) && !document.textContent?.trim())).map((document) => {
      const importedPage = Boolean(document.websiteImport && ["completed", "cancelled"].includes(document.websiteImport.status) && document.textContent?.trim());
      return { ...document, ...(importedPage ? { websiteImport: null, status: "indexed" } : {}), title: !importedPage && document.websiteImport && document.websiteImport.status !== "completed" ? importTitle(document.websiteImport.websiteUrl) : document.title, entryType: "document" as const };
    }),
    ...(snippets.data?.snippets ?? []).map((snippet) => ({ ...snippet, entryType: "snippet" as const })),
  ].sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()), [documents.data, snippets.data]);
  const filteredRows = useMemo(() => { const query = search.trim().toLowerCase(); return query ? rows.filter((row) => `${row.title} ${row.entryType === "snippet" ? row.content : row.sourceUrl ?? row.sourceType}`.toLowerCase().includes(query)) : rows; }, [rows, search]);
  const table = useReactTable({ data: filteredRows, columns: [], getCoreRowModel: getCoreRowModel(), getPaginationRowModel: getPaginationRowModel(), onPaginationChange: setPagination, state: { pagination } });
  const pageRows = table.getRowModel().rows.map((row) => row.original);

  if (businesses.isLoading) return <TableCardSkeleton columns={2} />;
  if (!business) return <PageSurface description="" title={t("sections.knowledge.title")}><p className="text-sm text-muted-foreground">{t("empty.description")}</p></PageSurface>;
  const uploadProgress = (row: Row) => {
    if (isImportRow(row)) {
      if (row.websiteImport.status === "failed" || row.websiteImport.status === "cancelled") return <span className="block min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm text-destructive/80">{t("sections.knowledge.websiteImport.previewFailed")}</span>;
      const value = Math.max(importProgress[`${row.websiteImport.id}:${row.revision ?? 0}`] ?? 0, websiteImportProgress(row.websiteImport));
      return <div className="flex min-w-0 flex-col gap-2"><div className="flex items-center gap-2"><Progress className="w-full [&_[data-slot=progress-track]]:h-1.5" value={value} /><span className="shrink-0 text-xs tabular-nums text-muted-foreground">{value}%</span></div></div>;
    }
    if (row.entryType !== "document" || row.active === false || row.sourceType === "website" || !["pending", "processing"].includes(row.status) || row.textContent?.trim()) return null;
    const value = Math.min(100, Math.max(0, Math.round(row.processingProgress ?? (row.status === "processing" ? 92 : 0))));
    return <div className="flex min-w-0 flex-col gap-2"><div className="flex items-center gap-2"><Progress className="w-full [&_[data-slot=progress-track]]:h-1.5" value={value} /><span className="shrink-0 text-xs tabular-nums text-muted-foreground">{value}%</span></div></div>;
  };
  const cancellingImport = Boolean(deleteCandidate && isImportRow(deleteCandidate) && deleteCandidate.websiteImport.status !== "failed");
  const documentPreview = (row: Document) => previewText(row.textContent ?? "") || (row.status === "error" ? row.error ?? t("sections.knowledge.previewError") : ["pending", "processing"].includes(row.status) ? t("sections.knowledge.previewPending") : t("table.documentPreviewHint"));

  const loading = documents.isLoading || snippets.isLoading;
  const failed = [businesses, documents, snippets].filter((query) => query.isError && !query.data);
  const allCount = (documents.data?.documents.length ?? 0) + (snippets.data?.snippets.length ?? 0);
  const addMenu = canManage ? <DropdownMenu><DropdownMenuTrigger render={<Button type="button"><Plus data-icon="inline-start" />{t("sections.knowledge.addKnowledge")}<ChevronDown data-icon="inline-end" /></Button>} /><DropdownMenuContent align="end" className="min-w-44 w-auto p-1"><DropdownMenuItem onClick={() => { setEditingSnippet(null); setForm("upload"); }}><Upload />{t("sections.knowledge.addKnowledgeOptions.upload")}</DropdownMenuItem><DropdownMenuItem onClick={() => { setEditingSnippet(null); setForm("website"); }}><Globe />{t("sections.knowledge.addKnowledgeOptions.website")}</DropdownMenuItem><DropdownMenuItem onClick={() => { setEditingSnippet(null); setForm("text"); }}><FileText />{t("sections.knowledge.addKnowledgeOptions.text")}</DropdownMenuItem></DropdownMenuContent></DropdownMenu> : null;

  return <PageSurface description="" title={t("sections.knowledge.title")}><div className="flex w-full flex-col gap-6">
    {loading || failed.length || !allCount ? null : <EntryToolbar action={addMenu} onSearch={(value) => { setSearch(value); setPagination(current => ({ ...current, pageIndex: 0 })); }} placeholder={t("sections.knowledge.search")} search={search} showSearch={allCount > 5} />}
    {failed.length ? <LoadError onRetry={() => failed.forEach((query) => void query.refetch())} retrying={failed.some((query) => query.isFetching)} title={t("sections.knowledge.loadFailed")} /> : loading ? <TableCardSkeleton columns={2} /> : !allCount ? <EmptyState action={addMenu} title={t("sections.knowledge.emptyState")}>{t("sections.knowledge.emptyHint")}</EmptyState> : !pageRows.length ? <EmptyState title={t("table.empty")} /> : <>
      <EntryList label={t("sections.knowledge.title")}>{pageRows.map((row) => {
        const open = row.entryType === "document" && viewingDocument?.id === row.id;
        const preview = row.entryType === "snippet" ? previewText(row.content) : documentPreview(row);
        return <EntryRow
          badge={isImportRow(row) ? <Badge variant={row.websiteImport.status === "failed" || row.websiteImport.status === "cancelled" ? "destructive" : "outline"}>{t(row.websiteImport.status === "failed" || row.websiteImport.status === "cancelled" ? "sections.knowledge.websiteImport.status.failed" : "sections.knowledge.websiteImport.status.inProgress")}</Badge> : row.entryType === "snippet" ? row.active ? null : <Badge variant="outline">{t("table.disabled")}</Badge> : row.active === false ? <Badge variant="outline">{t("table.disabled")}</Badge> : row.status === "indexed" ? null : <Badge variant={row.status === "error" ? "destructive" : "outline"}>{t(`sections.knowledge.status.${row.status === "processing" ? "indexing" : row.status === "pending" ? "queued" : row.status}`, { defaultValue: row.status })}</Badge>}
          detail={uploadProgress(row) ?? preview}
          expanded={row.entryType === "document" && !isImportRow(row) ? open : undefined}
          icon={<span aria-label={t(row.entryType === "snippet" ? "sections.knowledge.textBadge" : row.sourceType === "website" ? "sections.knowledge.websiteImport.badge" : "sections.knowledge.documentBadge")} title={t(row.entryType === "snippet" ? "sections.knowledge.textBadge" : row.sourceType === "website" ? "sections.knowledge.websiteImport.badge" : "sections.knowledge.documentBadge")} className="inline-flex size-5 shrink-0 items-center justify-center text-muted-foreground">{row.entryType === "snippet" ? <Text className="size-4" /> : row.sourceType === "website" ? <Globe className="size-4" /> : <FileText className="size-4" />}</span>}
          key={`${row.entryType}-${row.id}`}
          menu={canManage ? <DropdownMenu open={openActionId === row.id} onOpenChange={open => setOpenActionId(open ? row.id : null)}><DropdownMenuTrigger aria-expanded={openActionId === row.id} render={<Button aria-label={t("actions.moreOptions")} title={t("actions.moreOptions")} type="button" size="icon-sm" variant="ghost"><MoreHorizontal /></Button>} /><DropdownMenuContent align="end" side="bottom" sideOffset={8} className="min-w-0 w-fit p-1">{isImportRow(row) ? <DropdownMenuItem onClick={() => setDeleteCandidate(row)} variant="destructive"><Trash2 />{row.websiteImport.status === "failed" ? t("actions.delete") : t("actions.cancelImport")}</DropdownMenuItem> : <><DropdownMenuItem onClick={() => row.entryType === "snippet" ? updateSnippet.mutate({ id: row.id, active: !row.active }, { onError: () => toast.error(t("actions.saveFailed")) }) : documentAction.mutate({ id: row.id, method: "PATCH", active: row.active === false })}>{row.active === false ? <Play /> : <Pause />}{row.active === false ? t("actions.enable") : t("actions.disable")}</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem onClick={() => setDeleteCandidate(row)} variant="destructive"><Trash2 />{t("actions.delete")}</DropdownMenuItem></>}</DropdownMenuContent></DropdownMenu> : null}
          onOpen={isImportRow(row) || (row.entryType === "snippet" && !canManage) ? undefined : () => { if (row.entryType === "document") setViewingDocument(open ? null : row); else { setEditingSnippet(row); setForm("text"); } }}
          title={row.title}
        >{row.entryType === "document" && open ? documentContent.isLoading ? <div className="space-y-3 rounded-xl border p-4">{Array.from({ length: 6 }, (_, index) => <Skeleton className="h-4 w-full" key={index} />)}</div> : <Textarea className="max-h-80 resize-none overflow-y-auto text-sm leading-relaxed" rows={8} readOnly value={documentContent.isError ? t("sections.knowledge.previewError") : row.status === "error" ? row.error ?? t("sections.knowledge.previewError") : documentContent.data?.content.trim() || t("sections.knowledge.previewPending")} /> : null}</EntryRow>;
      })}</EntryList>
      {table.getPageCount() > 1 ? <DataTablePagination labels={{ rowsPerPage: t("pagination.rowsPerPage"), pageOf: (page, total) => t("pagination.pageOf", { page, total }), firstPage: t("pagination.firstPage"), previousPage: t("pagination.previousPage"), nextPage: t("pagination.nextPage"), lastPage: t("pagination.lastPage"), goToPage: (page) => t("pagination.goToPage", { page }) }} table={table} /> : null}
    </>}
    <AddKnowledgeSheet section="knowledge" mode={editingSnippet ? "edit" : "create"} snippet={editingSnippet} open={form === "text"} onOpenChange={(open) => { if (!open) { setForm(null); setEditingSnippet(null); } }} save={async (values) => { if (editingSnippet) await updateSnippet.mutateAsync({ id: editingSnippet.id, ...values }); else await addSnippet.mutateAsync(values); }} />
    <ImportWebsiteKnowledgeSheet open={form === "website"} onOpenChange={(open) => { if (!open) setForm(null); }} save={async (sourceUrl) => { await addWebsite.mutateAsync({ title: sourceUrl, sourceUrl }); }} />
    <UploadKnowledgeDocumentSheet section="knowledge" open={form === "upload"} onOpenChange={(open) => { if (!open) setForm(null); }} upload={async (values) => { await uploadDocument.mutateAsync(values); }} />
    <ConfirmDeleteDialog cancelLabel={t("actions.deleteCancel")} confirmLabel={t(cancellingImport ? "actions.cancelImport" : "actions.delete")} description={t(cancellingImport ? "actions.cancelImportDescription" : "actions.deleteDescription")} onConfirm={async () => { if (!deleteCandidate) return; if (deleteCandidate.entryType === "snippet") await deleteSnippet.mutateAsync(deleteCandidate.id); else await documentAction.mutateAsync({ id: deleteCandidate.id, method: cancellingImport ? "PATCH" : "DELETE", ...(cancellingImport ? { action: "cancel" } : {}) }); }} onOpenChange={(open) => { if (!open) setDeleteCandidate(null); }} open={deleteCandidate !== null} pending={deleteSnippet.isPending || documentAction.isPending} title={t(cancellingImport ? "actions.cancelImportTitle" : "actions.deleteTitle")} />
  </div></PageSurface>;
}
