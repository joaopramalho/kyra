import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { dashboardAggregatesQuery } from "./dashboard-aggregates";

describe("dashboard aggregates", () => {
  it("loads dashboard activity without depending on email message data", () => {
    const query = dashboardAggregatesQuery({
      businessId: "00000000-0000-0000-0000-000000000001",
      currentStart: new Date("2026-01-01T00:00:00.000Z"),
      previousStart: new Date("2025-12-01T00:00:00.000Z"),
      chartStart: new Date("2025-02-01T00:00:00.000Z"),
    });
    const { sql: statement } = new PgDialect().sqlToQuery(query);

    expect(statement).not.toMatch(/\bFROM\s+messages\b/i);
    expect(statement).toContain("FROM calls");
    expect(statement).toContain("FROM appointments");
  });
});
