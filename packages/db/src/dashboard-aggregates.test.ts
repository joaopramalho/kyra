import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { dashboardAggregatesQuery } from "./dashboard-aggregates";

describe("dashboard aggregates", () => {
  it("skips message aggregation when Email automation is disabled", () => {
    const query = dashboardAggregatesQuery({
      businessId: "00000000-0000-0000-0000-000000000001",
      currentStart: new Date("2026-01-01T00:00:00.000Z"),
      previousStart: new Date("2025-12-01T00:00:00.000Z"),
      chartStart: new Date("2025-02-01T00:00:00.000Z"),
      includeMessages: false,
    });
    const { sql: statement } = new PgDialect().sqlToQuery(query);

    expect(statement).not.toMatch(/\bFROM\s+messages\b/i);
    expect(statement).toContain("FROM calls");
    expect(statement).toContain("FROM appointments");
  });
});

it("does not read calls or expose failure records without voice", () => {
  const query = dashboardAggregatesQuery({
    businessId: "00000000-0000-0000-0000-000000000001",
    currentStart: new Date(), previousStart: new Date(), chartStart: new Date(),
    includeCalls: false,
  });
  const { sql } = new PgDialect().sqlToQuery(query);
  expect(sql).not.toMatch(/FROM calls/i);
  expect(sql).toContain("'[]'::json AS failures");
});
