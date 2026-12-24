import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  concurrentIndexName,
  LEGACY_BASELINE_MIGRATIONS,
  RAW_MIGRATIONS,
  ROLE_MIGRATION,
  SCHEMA_MIGRATIONS,
  separateStatements,
} from "./raw-migrations";

const migrationsDirectory = fileURLToPath(new URL("../../migrations", import.meta.url));

describe("raw migration manifest", () => {
  const filesOnDisk = readdirSync(migrationsDirectory)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  it("lists every hand-written migration file exactly once", () => {
    expect([...RAW_MIGRATIONS].sort()).toEqual(filesOnDisk);
  });

  it("keeps the role migration first and schema migrations ordered without duplicates", () => {
    expect(RAW_MIGRATIONS[0]).toBe(ROLE_MIGRATION);
    expect([...SCHEMA_MIGRATIONS]).toEqual([...SCHEMA_MIGRATIONS].sort());
    expect(new Set(RAW_MIGRATIONS).size).toBe(RAW_MIGRATIONS.length);
  });

  it("keeps the pre-journal baseline fixed at migration 0052", () => {
    expect(LEGACY_BASELINE_MIGRATIONS.at(-1)).toBe(
      "0052_calendar_sync_freshness.sql",
    );
    expect(LEGACY_BASELINE_MIGRATIONS).not.toContain(
      "0053_legacy_email_verified_backfill.sql",
    );
  });

  it("recognizes only validated concurrent-index migration directives", () => {
    expect(concurrentIndexName("-- lobbystack:concurrent-index product_events_business_sent_idx\nCREATE INDEX CONCURRENTLY ..."))
      .toBe("product_events_business_sent_idx");
    expect(concurrentIndexName("-- lobbystack:concurrent-index product-events;drop table users"))
      .toBeUndefined();
  });

  it("runs only marked files one statement at a time, and each statement can run again", () => {
    expect(separateStatements("ALTER TABLE a;\n--> statement-breakpoint\nALTER TABLE b;")).toBeUndefined();
    expect(separateStatements("-- lobbystack:statement-by-statement\nDROP INDEX IF EXISTS a;\n--> statement-breakpoint\nDROP INDEX IF EXISTS b;\n"))
      .toEqual(["-- lobbystack:statement-by-statement\nDROP INDEX IF EXISTS a;", "DROP INDEX IF EXISTS b;"]);
    const separated = filesOnDisk.flatMap((file) => separateStatements(readFileSync(`${migrationsDirectory}/${file}`, "utf8")) ?? [])
      .map((statement) => statement.replace(/^--.*$/gm, "").trim());
    expect(separated.length).toBeGreaterThan(0);
    for (const statement of separated) expect(statement).toMatch(/^(ALTER POLICY |DROP INDEX CONCURRENTLY IF EXISTS )[^;]*;$/);
  });

  it("does not seed or publish commercial prices by default", () => {
    const migration = readFileSync(new URL("../../migrations/0085_commercial_stripe.sql", import.meta.url), "utf8");
    expect(migration).toMatch(/publicly_available boolean NOT NULL DEFAULT false/i);
    expect(migration).toMatch(/accepts_affiliate boolean NOT NULL DEFAULT false/i);
    expect(migration).not.toMatch(/INSERT INTO public\.commercial_plans/i);
  });
});
