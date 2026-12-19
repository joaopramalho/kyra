"use client";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { PanelsLeftRight, Table2 } from "lucide-react";

export function ViewSwitch({ table, change }: { table: boolean; change: (value: boolean) => void }) {
  const { t } = useTranslation("common");
  return (
    <div className="lmc-switch">
      <button aria-label={t("workspaceView.directory")} aria-pressed={!table} onClick={() => change(false)}>
        <PanelsLeftRight size={16} />
      </button>
      <button aria-label={t("workspaceView.table")} aria-pressed={table} onClick={() => change(true)}>
        <Table2 size={16} />
      </button>
    </div>
  );
}

export function Directory<T extends { id: string }>({
  rows,
  toolbar,
  initial,
  empty,
  label,
  caption,
  detail,
  onSelect,
}: {
  onSelect?: (row: T) => void;
  rows: T[];
  toolbar: ReactNode;
  initial?: string | undefined;
  empty: string;
  label: (row: T) => string;
  caption: (row: T) => ReactNode;
  detail: (row: T) => ReactNode;
}) {
  const [selection, select] = useState(initial);
  const selected = rows.find((row) => row.id === selection) ?? rows[0];
  return (
    <div className="lmc-directory">
      <div className="lmc-index">
        <div className="lmc-bar">{toolbar}</div>
        <div className="lmc-scroll">
          {rows.map((row) => {
            const name = label(row);
            return (
              <button
                type="button"
                className="ph-mask"
                key={row.id}
                aria-pressed={row === selected}
                onClick={() => {
                  select(row.id);
                  onSelect?.(row);
                }}
              >
                <span className="lmc-initials">
                  {name
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((part) => part[0])
                    .join("")
                    .toUpperCase()}
                </span>
                <span>
                  <strong className="ph-mask">{name}</strong>
                  <small>{caption(row)}</small>
                </span>
              </button>
            );
          })}
        </div>
        {!selected && <p className="p-6 text-center text-sm text-muted-foreground">{empty}</p>}
      </div>
      {selected && (
        <article className="lmc-pane ph-mask ph-no-capture" key={selected.id}>
          <div className="lmc-selected">
            <span className="lmc-initials">
              {label(selected)
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((part) => part[0])
                .join("")
                .toUpperCase()}
            </span>
            <h2 className="ph-mask">{label(selected)}</h2>
          </div>
          {detail(selected)}
        </article>
      )}
    </div>
  );
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="lmc-facts">
      {items.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
