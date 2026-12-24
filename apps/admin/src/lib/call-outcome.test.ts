import { describe, expect, it } from "vitest";

import {
  classifyCall,
  formatCallDispositionSummary,
} from "./call-outcome";

const t = ((key: string) => key) as Parameters<
  typeof formatCallDispositionSummary
>[1];

describe("formatCallDispositionSummary", () => {
  it.each(["contact_blocked", "blocked_contact"])("renders %s call dispositions as blocked outcomes", (disposition) => {
    expect(formatCallDispositionSummary(disposition, t)).toBe(
      "outcome.contactBlocked",
    );
  });

  it("renders abuse call dispositions as abuse outcomes", () => {
    expect(formatCallDispositionSummary("abuse_ended", t)).toBe("outcome.abuse");
  });

  it("renders spam call dispositions as spam outcomes", () => {
    expect(formatCallDispositionSummary("spam_ended", t)).toBe("outcome.spam");
  });
});


describe("classifyCall", () => {
  const call = { status: "completed", disposition: null as string | null, endedAt: "2026-12-01T12:00:00Z" };
  it.each([
    ["booked", { outcome: { kind: "booked" } as never }],
    ["message", { outcome: { kind: "message_taking" } as never }],
    ["transferred", { disposition: "transfer_completed" }],
    ["failed", { disposition: "transfer_no_answer" }],
    ["failed", { status: "failed" }],
    ["failed", { disposition: "connection_lost" }],
    ["answered", { disposition: "caller_hung_up" }],
    ["blocked", { disposition: "contact_blocked" }],
    ["blocked", { disposition: "blocked_contact" }],
    ["live", { status: "started", endedAt: null }],
    ["answered", {}],
  ])("reads a call as %s", (result, change) => {
    expect(classifyCall({ ...call, ...change })).toBe(result);
  });
});
