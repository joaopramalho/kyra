"use client";
import { CallTranscriptPanel } from "./live-call-detail-surface";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs";
import { Directory, Facts, ViewSwitch } from "./workspace-directory";

import { subscribeRealtimeQuery } from "@/lib/realtime-query";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  useReactTable,
  type ColumnDef,
  type PaginationState,
} from "@tanstack/react-table";
import { Pause, Play, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { CallRecordingPlayer } from "@/components/audio/call-recording-player";
import { DataTablePagination } from "@/components/data-table/pagination";
import { TableCardSkeleton } from "@/components/loading-skeletons";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CallOutcome } from "../../../../packages/domain/src/server/callOutcome";
import { formatCallOutcomeSummary } from "@/lib/call-outcome";
import { formatDateTime } from "@/lib/locale";
import { formatPhoneNumberDisplay } from "@/lib/phone";

type Business = { businessId: string; active: boolean };
type Call = {
  outcome: CallOutcome;
  id: string;
  providerCallId: string;
  status: string;
  disposition: string | null;
  reason: string | null;
  startedAt: string;
  providerDurationSeconds: number | null;
  contactName: string | null;
  contactPhone: string | null;
  recordingState: "available" | "pending" | "expired" | "missing";
  transcriptPreview: string | null;
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error("Unable to load live call data.");
  return (await response.json()) as T;
}

export function LiveCallsSurface() {
  const [tableMode, setTableMode] = useState(false);
  const { t: ui } = useTranslation("common");
  const { i18n, t } = useTranslation("calls");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const [activeRecordingId, setActiveRecordingId] = useState<string | null>(null);
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 });
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => getJson<{ businesses: Business[] }>("/api/businesses"),
  });
  const business = businesses.data?.businesses.find((item) => item.active) ?? businesses.data?.businesses[0];
  const calls = useQuery({
    queryKey: ["calls", business?.businessId],
    queryFn: () => getJson<{ calls: Call[] }>("/api/calls?limit=50"),
    enabled: Boolean(business),
  });
  const activeCalls = useQuery({
    queryKey: ["active-calls", business?.businessId],
    queryFn: () => getJson<{ active: number }>(`/api/calls/active?businessId=${encodeURIComponent(business!.businessId)}`),
    enabled: Boolean(business),
    retry: false,
    refetchInterval: 5_000,
  });
  const recording = useQuery({
    queryKey: ["call-recording", activeRecordingId],
    queryFn: () => getJson<{ url: string }>(`/api/calls/${encodeURIComponent(activeRecordingId!)}/recording`),
    enabled: Boolean(activeRecordingId),
  });

  useEffect(() => {
    if (!business?.businessId) return;
    return subscribeRealtimeQuery(
      queryClient,
      business?.businessId,
      ["calls", business?.businessId],
      ["call.started", "call.updated", "call.completed", "recording.available"],
    );
  }, [business?.businessId, queryClient]);

  useEffect(() => {
    if (!business?.businessId) return;
    return subscribeRealtimeQuery(
      queryClient,
      business.businessId,
      ["active-calls", business.businessId],
      ["call.started", "call.updated", "call.completed"],
    );
  }, [business?.businessId, queryClient]);

  const rows = useMemo(() => calls.data?.calls ?? [], [calls.data]);
  const [status, setStatus] = useState("");
  const statuses = Array.from(new Set(rows.map((row) => row.status)));
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const subset = status ? rows.filter((row) => row.status === status) : rows;
    if (!query) return subset;
    return subset.filter((call) =>
      [call.contactName, call.contactPhone, call.reason, call.disposition, call.transcriptPreview]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }, [rows, search, status]);

  useEffect(() => {
    setPagination((current) => {
      const finalPage = Math.max(0, Math.ceil(filteredRows.length / current.pageSize) - 1);
      return current.pageIndex > finalPage ? { ...current, pageIndex: finalPage } : current;
    });
  }, [filteredRows.length]);

  const columns = useMemo<Array<ColumnDef<Call>>>(
    () => [
      {
        id: "caller",
        accessorFn: (call) => call.contactName ?? t("table.unknownCaller"),
        header: () => t("table.caller"),
        cell: ({ row }) => (
          <span
            className="ph-mask line-clamp-2 max-w-56 break-all font-medium"
            title={row.original.contactName ?? t("table.unknownCaller")}
          >
            {row.original.contactName ?? t("table.unknownCaller")}
          </span>
        ),
      },
      {
        id: "number",
        accessorFn: (call) => call.contactPhone ?? t("table.noNumber"),
        header: () => t("table.number"),
        cell: ({ row }) => (
          <span className="ph-mask">
            {row.original.contactPhone
              ? formatPhoneNumberDisplay(row.original.contactPhone, i18n.language)
              : t("table.noNumber")}
          </span>
        ),
      },
      {
        id: "purpose",
        accessorFn: (call) => call.reason ?? t("outcome.none"),
        header: () => t("table.purpose"),
        cell: ({ row }) => (
          <span className="type-body-muted line-clamp-2 break-all">
            {row.original.outcome?.kind !== "none"
              ? formatCallOutcomeSummary(row.original.outcome, i18n.language, t)
              : row.original.transcriptPreview?.trim() || t("outcome.none")}
          </span>
        ),
      },
      {
        id: "time",
        accessorFn: (call) => call.startedAt,
        header: () => <span className="block text-right">{t("table.time")}</span>,
        cell: ({ row }) => (
          <span className="block text-right">
            {formatDateTime(row.original.startedAt, i18n.language, { dateStyle: "medium", timeStyle: "short" })}
          </span>
        ),
      },
      {
        id: "play",
        header: () => null,
        cell: ({ row }) => {
          const call = row.original;
          if (call.recordingState !== "available") {
            return (
              <span className="type-body-muted">
                {call.recordingState === "pending" ? t("actions.audioPending") : t("actions.audioUnavailable")}
              </span>
            );
          }
          const active = call.id === activeRecordingId;
          return (
            <Button
              aria-label={active ? t("actions.pause") : t("actions.play")}
              onClick={(event) => {
                event.stopPropagation();
                setActiveRecordingId((current) => (current === call.id ? null : call.id));
              }}
              size="icon-sm"
              title={active ? t("actions.pause") : t("actions.play")}
              variant="ghost"
            >
              {active ? <Pause className="size-4" /> : <Play className="size-4" />}
            </Button>
          );
        },
      },
    ],
    [activeRecordingId, i18n.language, t],
  );

  const table = useReactTable({
    columns,
    data: filteredRows,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    onPaginationChange: setPagination,
    state: { pagination },
  });
  const liveCalls =
    activeCalls.isError ||
    activeCalls.fetchStatus === "paused" ||
    !activeCalls.data ||
    now - activeCalls.dataUpdatedAt > 15_000
      ? null
      : activeCalls.data.active;

  const toolbar = (
    <>
      <div className="relative flex-1 min-w-0">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          className="pl-10"
          onChange={(event) => {
            setSearch(event.target.value);
            setPagination((current) => ({ ...current, pageIndex: 0 }));
          }}
          placeholder={t("filters.searchPlaceholder")}
          value={search}
        />
      </div>
      <select
        aria-label={ui("workspaceView.status")}
        value={status}
        onChange={(event) => {
          setStatus(event.target.value);
          setPagination((current) => ({ ...current, pageIndex: 0 }));
        }}
      >
        <option value="">{ui("workspaceView.all")}</option>
        {statuses.map((value) => (
          <option key={value} value={value}>
            {value?.replaceAll("_", " ")}
          </option>
        ))}
      </select>
      <ViewSwitch table={tableMode} change={setTableMode} />
    </>
  );
  return (
    <div className="flex flex-1 flex-col gap-6">
      <PageHeader
        actions={
          <div className="inline-flex shrink-0 items-center gap-2">
            {activeCalls.isLoading ? (
              <Skeleton className="h-6 w-8" />
            ) : liveCalls === null ? (
              <span className="text-sm text-muted-foreground">{t("page.liveUnavailable")}</span>
            ) : (
              <span className="text-base font-semibold leading-none">{liveCalls.toLocaleString(i18n.language)}</span>
            )}
            {!activeCalls.isLoading && (
              <span className="relative flex size-2.5 shrink-0" aria-hidden="true" data-testid="live-call-indicator">
                {liveCalls !== null && liveCalls > 0 && (
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500/45" />
                )}
                <span
                  className={`relative inline-flex size-2.5 rounded-full ${liveCalls === null ? "bg-muted-foreground" : "bg-emerald-500"}`}
                />
              </span>
            )}
          </div>
        }
        title={t("page.title")}
      />
      {tableMode && <div className="lmc-bar">{toolbar}</div>}
      <CallRecordingPlayer
        autoPlay
        downloadLabel={t("actions.download")}
        initialDurationSeconds={rows.find((call) => call.id === activeRecordingId)?.providerDurationSeconds ?? 0}
        onEnded={() => setActiveRecordingId(null)}
        pauseLabel={t("actions.pause")}
        playLabel={t("actions.play")}
        src={recording.data?.url ?? null}
        variant="hidden"
      />
      {businesses.isLoading || calls.isLoading ? (
        <TableCardSkeleton columns={5} />
      ) : (
        <>
          {!tableMode ? (
            <Directory
              key={business?.businessId}
              rows={table.getRowModel().rows.map((row) => row.original)}
              toolbar={toolbar}
              empty={t("table.empty")}
              label={(call) => call.contactName || call.contactPhone || t("table.unknownCaller")}
              caption={(call) => (
                <>
                  {call.status?.replaceAll("_", " ")} ·{" "}
                  {formatDateTime(call.startedAt, i18n.language, {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </>
              )}
              detail={(call) => {
                const play = table
                  .getRowModel()
                  .rows.find((row) => row.original === call)
                  ?.getVisibleCells()
                  .find((cell) => cell.column.id === "play");
                return (
                  <>
                    <div className="lmc-pane-head">
                      <h2>
                        {call.contactPhone
                          ? formatPhoneNumberDisplay(call.contactPhone, i18n.language)
                          : t("table.noNumber")}
                      </h2>
                      {play && flexRender(play.column.columnDef.cell, play.getContext())}
                    </div>
                    <Facts
                      items={[
                        [ui("workspaceView.status"), call.status?.replaceAll("_", " ")],
                        [
                          ui("workspaceView.duration"),
                          call.providerDurationSeconds == null
                            ? "—"
                            : Math.floor(call.providerDurationSeconds / 60) +
                              "m " +
                              (call.providerDurationSeconds % 60) +
                              "s",
                        ],
                        [
                          ui("workspaceView.from"),
                          formatDateTime(call.startedAt, i18n.language, { dateStyle: "medium", timeStyle: "short" }),
                        ],
                      ]}
                    />
                    <Tabs defaultValue="summary">
                      <TabsList>
                        <TabsTrigger value="summary">{ui("workspaceView.summary")}</TabsTrigger>
                        <TabsTrigger value="history">{ui("workspaceView.transcript")}</TabsTrigger>
                      </TabsList>
                      <TabsContent value="summary">
                        <p>
                          {call.outcome && call.outcome.kind !== "none"
                            ? formatCallOutcomeSummary(call.outcome, i18n.language, t)
                            : call.reason || call.disposition || t("outcome.none")}
                        </p>
                        {call.transcriptPreview && <blockquote>{call.transcriptPreview}</blockquote>}
                      </TabsContent>
                      <TabsContent value="history">
                        {business && <CallTranscriptPanel businessId={business.businessId} callId={call.id} />}
                      </TabsContent>
                    </Tabs>
                    <Button onClick={() => router.push("/calls/" + encodeURIComponent(call.id))}>
                      {ui("workspaceView.open")}
                    </Button>
                  </>
                );
              }}
            />
          ) : (
            <>
              <p className="text-xs text-muted-foreground md:hidden">{t("table.scrollHint")}</p>
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard focus is required to scroll this labeled table region. */}
              <div
                aria-label={t("table.accessibleLabel")}
                className="overflow-x-auto rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                role="region"
                tabIndex={0}
              >
                <TableCard>
                  <Table className="min-w-[56rem] table-fixed" containerClassName="overflow-visible">
                    <TableHeader>
                      {table.getHeaderGroups().map((group) => (
                        <TableRow key={group.id}>
                          {group.headers.map((header) => (
                            <TableHead
                              className={
                                header.column.id === "purpose"
                                  ? "min-w-80"
                                  : header.column.id === "play"
                                    ? "w-12 text-right"
                                    : undefined
                              }
                              key={header.id}
                            >
                              {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                            </TableHead>
                          ))}
                        </TableRow>
                      ))}
                    </TableHeader>
                    <TableBody>
                      {table.getRowModel().rows.map((row) => (
                        <TableRow
                          className="h-12 cursor-pointer"
                          data-state={row.original.id === activeRecordingId ? "selected" : undefined}
                          key={row.id}
                          onClick={() => router.push(`/calls/${row.original.id}`)}
                        >
                          {row.getVisibleCells().map((cell) => (
                            <TableCell
                              className={
                                cell.column.id === "purpose"
                                  ? "max-w-0 whitespace-normal"
                                  : cell.column.id === "caller"
                                    ? "max-w-56 whitespace-normal"
                                    : cell.column.id === "play"
                                      ? "w-12 text-right"
                                      : undefined
                              }
                              key={cell.id}
                            >
                              {flexRender(cell.column.columnDef.cell, cell.getContext())}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                      {table.getRowModel().rows.length === 0 ? (
                        <TableRow>
                          <TableCell className="h-24 text-center text-muted-foreground" colSpan={5}>
                            {t("table.empty")}
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </TableBody>
                  </Table>
                </TableCard>
              </div>
            </>
          )}
          <DataTablePagination
            labels={{
              rowsPerPage: t("pagination.rowsPerPage"),
              pageOf: (page, total) => t("pagination.pageOf", { page, total }),
              firstPage: t("pagination.firstPage"),
              previousPage: t("pagination.previousPage"),
              nextPage: t("pagination.nextPage"),
              lastPage: t("pagination.lastPage"),
              goToPage: (page) => t("pagination.goToPage", { page }),
            }}
            table={table}
          />
        </>
      )}
    </div>
  );
}
