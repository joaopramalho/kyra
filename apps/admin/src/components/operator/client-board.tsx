"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";

import { EmptyState } from "@/components/load-error";
import { SearchField } from "@/components/search-field";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Surface } from "@/components/ui/surface";
import { BOARD_SORTS, BOARD_VIEWS, inBoardView, matchesBoardSearch, sortBoard, clientHref, type BoardClient, type BoardSort, type BoardView } from "@/lib/client-board";
import { formatPhoneNumberDisplay } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { ClientStatusBadge, StepDot, UsageBar, useStepLabel } from "./client-status";
import { LocalTime } from "./local-time";

const columns = "lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.7fr)_minmax(8rem,0.9fr)_4rem_5.5rem_6.5rem] lg:items-center lg:gap-5";

export function ClientBoard({ clients }: { clients: BoardClient[] }) {
  const { t, i18n } = useTranslation("internal");
  // The address holds the filters, so going back from a client returns to the same list.
  const params = useSearchParams();
  const view: BoardView = BOARD_VIEWS.find((value) => value === params.get("view")) ?? "all";
  const sort: BoardSort = BOARD_SORTS.find((value) => value === params.get("sort")) ?? "attention";
  const query = params.get("q")?.slice(0, 160) ?? "";
  const [search, setSearch] = useState(query);
  // Opening the plain list again clears the box too.
  useEffect(() => { if (!query) setSearch(""); }, [query]);
  const term = useDeferredValue(search);

  function change(next: Partial<{ search: string; view: BoardView; sort: BoardSort }>) {
    const state = { search, view, sort, ...next };
    setSearch(state.search);
    const address = new URLSearchParams();
    if (state.search.trim()) address.set("q", state.search.trim());
    if (state.view !== "all") address.set("view", state.view);
    if (state.sort !== "attention") address.set("sort", state.sort);
    window.history.replaceState(null, "", `/internal/clients${address.size ? `?${address}` : ""}`);
  }

  if (!clients.length) {
    return <EmptyState action={<Link className={buttonVariants()} href="/internal/clients/new"><Plus data-icon="inline-start" />{t("board.create")}</Link>} title={t("board.emptyTitle")}>{t("board.emptyBody")}</EmptyState>;
  }
  const found = clients.filter((client) => matchesBoardSearch(client, term));
  const shown = sortBoard(found.filter((client) => inBoardView(client, view)), sort);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SearchField label={t("board.search")} onChange={(value) => change({ search: value })} value={search} />
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          {t("board.sortLabel")}
          <NativeSelect onChange={(event) => change({ sort: event.target.value as BoardSort })} value={sort}>
            {BOARD_SORTS.map((value) => <NativeSelectOption key={value} value={value}>{t(`board.sort.${value}`)}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      </div>
      <div aria-label={t("board.views")} className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0" role="group">
        {BOARD_VIEWS.map((value) => (
          <button
            aria-pressed={view === value}
            className="flex h-9 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-medium text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground"
            key={value} onClick={() => change({ view: value })} type="button"
          >
            {t(`board.view.${value}`)}<span className="tabular-nums opacity-70">{found.filter((client) => inBoardView(client, value)).length}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyState action={<Button onClick={() => change({ search: "", view: "all" })} type="button" variant="outline">{t("board.clear")}</Button>} title={t("board.noMatchTitle")}>{t("board.noMatchBody")}</EmptyState>
      ) : (
        <Surface>
          <div aria-hidden="true" className={cn("hidden border-b bg-muted/40 px-5 py-3 text-sm font-medium text-muted-foreground", columns)}>
            {(["client", "status", "minutes", "calls", "cost", "lastCall"] as const).map((column) => <span className={cn(["calls", "cost", "lastCall"].includes(column) && "text-right")} key={column}>{t(`board.column.${column}`)}</span>)}
          </div>
          <ul className="divide-y">{shown.map((client) => <BoardRow client={client} key={client.id} language={i18n.language} />)}</ul>
        </Surface>
      )}
      <p aria-live="polite" className="text-sm text-muted-foreground">{t("board.shown", { count: shown.length })}</p>
    </div>
  );
}

function BoardRow({ client, language }: { client: BoardClient; language: string }) {
  const { t } = useTranslation("internal");
  const stepLabel = useStepLabel();
  const number = new Intl.NumberFormat(language);
  const minutes = client.minutesLimit === null
    ? t("board.noLimit", { used: number.format(client.minutesUsed) })
    : t("board.minutesOf", { used: number.format(client.minutesUsed), limit: number.format(client.minutesLimit) });
  const cost = client.costUsd === null ? "—" : new Intl.NumberFormat(language, { style: "currency", currency: "USD" }).format(client.costUsd);
  const name = <span className="type-item-title block truncate">{client.name}</span>;
  return (
    <li className={cn("relative flex flex-col gap-3 px-5 py-4 transition-colors has-[a:hover]:bg-muted/40", columns)}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {/* The whole row opens the client. One set up elsewhere has no page here. */}
          {client.managed ? <Link className="min-w-0 outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset" href={clientHref(client)}>{name}</Link> : name}
          <ClientStatusBadge status={client.status} />
        </div>
        <p className="truncate text-sm text-muted-foreground">{client.ownerEmail ?? t("board.noOwner")}</p>
        <p className="truncate text-sm text-muted-foreground">{client.phone ? formatPhoneNumberDisplay(client.phone, language) : t("board.noPhone")}</p>
      </div>
      <div className="flex min-w-0 gap-2.5 text-sm">
        <StepDot client={client} />
        <div className="min-w-0">
          <p className={cn("leading-6", client.waitingOn === "operator" ? "font-medium" : "text-muted-foreground")}>{stepLabel(client)}</p>
          {client.waitingSince ? <LocalTime className="text-muted-foreground" format="relative" value={client.waitingSince} /> : null}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4 lg:contents">
        <div className="col-span-2 flex flex-col gap-1.5 sm:col-span-1">
          <dt className="text-muted-foreground lg:sr-only">{t("board.column.minutes")}</dt>
          <dd className="flex flex-col gap-1.5 tabular-nums">{minutes}<UsageBar label={t("board.column.minutes")} limit={client.minutesLimit} used={client.minutesUsed} warningPercent={client.warningPercent} /></dd>
        </div>
        <div className="lg:text-right"><dt className="text-muted-foreground lg:sr-only">{t("board.column.calls")}</dt><dd className="tabular-nums">{number.format(client.callsUsed)}</dd></div>
        <div className="lg:text-right" title={client.costMissing ? t("board.costPartialHint", { count: client.costMissing }) : undefined}>
          <dt className="text-muted-foreground lg:sr-only">{t("board.column.cost")}</dt>
          <dd className="tabular-nums">{client.costMissing && client.costUsd !== null ? t("board.costPartial", { cost }) : cost}</dd>
        </div>
        <div className="lg:text-right"><dt className="text-muted-foreground lg:sr-only">{t("board.column.lastCall")}</dt><dd>{client.lastCallAt ? <LocalTime format="relative" value={client.lastCallAt} /> : <span className="text-muted-foreground">{t("common.never")}</span>}</dd></div>
      </dl>
    </li>
  );
}
