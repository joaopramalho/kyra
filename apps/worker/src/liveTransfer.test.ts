import { afterEach, describe, expect, it, vi } from "vitest";
import type { BusinessContextSnapshot } from "@lobbystack/shared";
import { APIConnectionTimeoutError } from "openai";

const domain = vi.hoisted(() => ({
  prepareLiveCallTransfer: vi.fn(),
  recordLiveCallTransferResult: vi.fn(),
  settleLiveTransfer: vi.fn(),
}));
vi.mock("@lobbystack/domain", async (original) => ({ judgeTransferLeg: (await original<{ judgeTransferLeg: unknown }>()).judgeTransferLeg, ...domain }));

import { createLiveTransfer } from "./liveTransfer";

const call = { businessId: "biz_1", callId: "call_1", sessionId: "live_1" };

function setup(overrides: Partial<BusinessContextSnapshot> = {}, findLeg?: () => Promise<{ status: string; durationSeconds: number | null } | undefined>) {
  vi.clearAllMocks();
  domain.prepareLiveCallTransfer.mockResolvedValue("preparing");
  domain.recordLiveCallTransferResult.mockResolvedValue(undefined);
  domain.settleLiveTransfer.mockResolvedValue(true);
  const onUnanswered = vi.fn();
  const refer = vi.fn<(...params: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
  const lifetime = new AbortController();
  const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const snapshot = {
    transferPolicy: { mode: "on_request", transferNumber: "+14155550123" },
    hours: [], closures: [], timezone: "UTC",
    ...overrides,
  } as BusinessContextSnapshot;
  const handoff = createLiveTransfer({
    domain: { db: {} as never },
    client: { live: { sessions: { refer } } } as never,
    snapshot,
    call,
    signal: lifetime.signal,
    onUnanswered,
    ...(findLeg ? { findLeg } : {}),
  });
  return { onUnanswered, handoff, refer, lifetime, log };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("worker SIP handoff", () => {
  it.each(["+14155550123", "+5511987654321"])("submits an authorized configured E.164 destination exactly once", async (number) => {
    const { handoff, refer, log } = setup({ transferPolicy: { mode: "always", transferNumber: number } });
    const explicit = handoff.request({ callerRequested: true });
    const urgent = handoff.request({ urgent: true });
    await expect(Promise.all([explicit, urgent])).resolves.toEqual(["submitted", "submitted"]);
    expect(refer).toHaveBeenCalledExactlyOnceWith("live_1", { target_uri: `tel:${number}` }, { timeout: 8_000, maxRetries: 0 });
    expect(domain.prepareLiveCallTransfer).toHaveBeenCalledExactlyOnceWith(expect.anything(), call);
    expect(domain.recordLiveCallTransferResult).toHaveBeenLastCalledWith(expect.anything(), { ...call, result: "submitted" });
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("already_requested");
    await expect(handoff.finalize()).resolves.toBe("outcome_unknown");
    expect(domain.recordLiveCallTransferResult).toHaveBeenLastCalledWith(expect.anything(), { ...call, result: "outcome_unknown" });
    expect(handoff.providerMayHaveTransfer()).toBe(true);
    expect(log.mock.calls.flat().join(" ")).not.toContain(number);
    for (const name of ["policy_evaluated", "preparation", "refer_submitted", "provider_response", "outcome_unknown"]) {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(`"event":"live.transfer.${name}"`));
    }
  });

  it.each([
    { mode: "never", transferNumber: "+14155550123" },
    { mode: "during_business_hours", transferNumber: "+14155550123" },
    { mode: "on_urgent", transferNumber: "+14155550123" },
    { mode: "on_request" },
    { mode: "on_request", transferNumber: "+1;transport=tcp" },
  ] satisfies BusinessContextSnapshot["transferPolicy"][])("does not reserve or submit when policy rejects %j", async (transferPolicy) => {
    const { handoff, refer, log } = setup({ transferPolicy });
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("unavailable");
    expect(refer).not.toHaveBeenCalled();
    expect(domain.prepareLiveCallTransfer).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"allowed":false'));
  });

  it("honors a closure during open hours", async () => {
    const now = new Date();
    const { handoff, refer } = setup({
      transferPolicy: { mode: "during_business_hours", transferNumber: "+14155550123" },
      hours: [{ dayOfWeek: now.getUTCDay(), openMinutes: 0, closeMinutes: 1_440 }],
      closures: [{ startsAt: new Date(now.getTime() - 3_600_000).toISOString(), endsAt: new Date(now.getTime() + 3_600_000).toISOString(), reason: "Test" }],
    });
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("unavailable");
    expect(refer).not.toHaveBeenCalled();
  });

  it.each(["capability_unavailable", "usage_limit_reached", "already_requested"])("does not send REFER after %s", async (state) => {
    const { handoff, refer } = setup();
    domain.prepareLiveCallTransfer.mockResolvedValueOnce(state);
    await expect(handoff.request({ callerRequested: true })).resolves.toBe(state === "already_requested" ? state : "unavailable");
    expect(refer).not.toHaveBeenCalled();
  });

  it("treats API rejection as a failure, allows message fallback and avoids a retry", async () => {
    const { handoff, refer } = setup();
    refer.mockRejectedValueOnce({ status: 403, message: "Private provider text" });
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("unavailable");
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("unavailable");
    await expect(handoff.finalize()).resolves.toBe("failed");
    expect(refer).toHaveBeenCalledOnce();
    expect(handoff.providerMayHaveTransfer()).toBe(false);
  });

  it.each([
    [new APIConnectionTimeoutError(), "timed_out"],
    [{ status: 408 }, "timed_out"],
    [{ status: 503 }, "outcome_unknown"],
  ])("records ambiguous REFER failure as %j / %s without retry or message fallback", async (error, result) => {
    const { handoff, refer } = setup();
    refer.mockRejectedValueOnce(error);
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("outcome_unknown");
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("already_requested");
    await expect(handoff.finalize()).resolves.toBe(result);
    expect(refer).toHaveBeenCalledOnce();
  });

  it("stops before REFER when the caller disconnects during reservation", async () => {
    const { handoff, refer, lifetime } = setup();
    domain.prepareLiveCallTransfer.mockImplementationOnce(async () => {
      lifetime.abort();
      return "preparing";
    });
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("unavailable");
    expect(refer).not.toHaveBeenCalled();
    expect(domain.recordLiveCallTransferResult).toHaveBeenCalledWith(expect.anything(), { ...call, result: "caller_disconnected" });
  });

  it("keeps a remote close racing with REFER acceptance unconfirmed", async () => {
    const { handoff, refer, lifetime } = setup();
    let accept!: () => void;
    refer.mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }));
    const attempt = handoff.request({ callerRequested: true });
    await vi.waitFor(() => expect(refer).toHaveBeenCalledOnce());
    lifetime.abort();
    const finalizing = handoff.finalize();
    accept();
    await expect(attempt).resolves.toBe("submitted");
    await expect(finalizing).resolves.toBe("outcome_unknown");
  });

  it.each([["no-answer", "no_answer"], ["busy", "busy"], ["failed", "failed"]])("gives the caller back to the receptionist after %s", async (status, reason) => {
    vi.useFakeTimers();
    const { handoff, onUnanswered } = setup({}, async () => ({ status, durationSeconds: 0 }));
    await handoff.request({ callerRequested: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(domain.settleLiveTransfer).toHaveBeenCalledExactlyOnceWith(expect.anything(), { businessId: "biz_1", callId: "call_1", settlement: { kind: "unanswered", reason } });
    expect(onUnanswered).toHaveBeenCalledExactlyOnceWith(true);
    expect(handoff.providerMayHaveTransfer()).toBe(false);
    await expect(handoff.request({ callerRequested: true })).resolves.toBe("unavailable");
    await expect(handoff.finalize()).resolves.toBe("unanswered");
  });

  it("stays quiet while the team is ringing and once someone answers", async () => {
    vi.useFakeTimers();
    let status = "ringing";
    const { handoff, onUnanswered } = setup({}, async () => ({ status, durationSeconds: null }));
    await handoff.request({ callerRequested: true });
    await vi.advanceTimersByTimeAsync(50_000);
    status = "in-progress";
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onUnanswered).not.toHaveBeenCalled();
    expect(handoff.providerMayHaveTransfer()).toBe(true);
  });

  it("gives up before the silence limit when the transfer never left", async () => {
    vi.useFakeTimers();
    const { handoff, onUnanswered } = setup({}, async () => { throw new Error("lookup failed"); });
    await handoff.request({ callerRequested: true });
    await vi.advanceTimersByTimeAsync(44_000);
    expect(onUnanswered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onUnanswered).toHaveBeenCalledOnce();
  });

  it("leaves the outcome to the queued check once the caller is gone", async () => {
    vi.useFakeTimers();
    const { handoff, onUnanswered, lifetime } = setup({}, async () => ({ status: "no-answer", durationSeconds: 0 }));
    await handoff.request({ callerRequested: true });
    lifetime.abort();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(domain.settleLiveTransfer).not.toHaveBeenCalled();
    expect(onUnanswered).not.toHaveBeenCalled();
  });

  it("doesn't promise a callback that wasn't saved", async () => {
    vi.useFakeTimers();
    const { handoff, onUnanswered } = setup({}, async () => ({ status: "busy", durationSeconds: 0 }));
    domain.settleLiveTransfer.mockRejectedValueOnce(new Error("database down"));
    await handoff.request({ callerRequested: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onUnanswered).toHaveBeenCalledExactlyOnceWith(false);
  });
});
