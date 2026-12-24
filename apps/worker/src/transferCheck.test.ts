import { beforeEach, describe, expect, it, vi } from "vitest";

const domain = vi.hoisted(() => ({
  enqueueLiveTransferCheck: vi.fn(async () => undefined),
  loadUnsettledLiveTransfer: vi.fn(),
  settleLiveTransfer: vi.fn(async () => true),
  getCachedBusinessSnapshot: vi.fn(async () => ({ transferPolicy: { transferNumber: "+14155550123" } })),
}));
vi.mock("@lobbystack/domain", async (original) => ({ judgeTransferLeg: (await original<{ judgeTransferLeg: unknown }>()).judgeTransferLeg, ...domain }));

import { checkLiveTransfer, createTransferLookup } from "./transferCheck";

const context = { db: {} as never };
const startedAt = new Date("2026-12-24T10:00:00Z");
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const check = (lookup: Parameters<typeof checkLiveTransfer>[1], extra: { requestedAt?: Date; connected?: boolean } = {}) =>
  checkLiveTransfer(context, lookup, { businessId: "biz_1", callId: "call_1", requestedAt: ago(1), attempt: 2, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  domain.loadUnsettledLiveTransfer.mockResolvedValue({ startedAt, ended: true, callerPhone: "+13055550117" });
});

describe("checkLiveTransfer", () => {
  it("settles from the caller's own transfer leg", async () => {
    const lookup = vi.fn(async () => ({ status: "no-answer", durationSeconds: 0 }));
    await expect(check(lookup)).resolves.toBe("settled");
    expect(lookup).toHaveBeenCalledWith({ startedAt, callerPhone: "+13055550117", destination: "+14155550123" });
    expect(domain.settleLiveTransfer).toHaveBeenCalledWith(context, { businessId: "biz_1", callId: "call_1", settlement: { kind: "unanswered", reason: "no_answer" } });
  });

  it("does nothing once the transfer is settled", async () => {
    domain.loadUnsettledLiveTransfer.mockResolvedValue(null);
    await expect(check(vi.fn())).resolves.toBe("skipped");
    expect(domain.enqueueLiveTransferCheck).not.toHaveBeenCalled();
  });

  it("leaves a running call to the worker holding it", async () => {
    domain.loadUnsettledLiveTransfer.mockResolvedValue({ startedAt, ended: false });
    const lookup = vi.fn();
    await expect(check(lookup)).resolves.toBe("waiting");
    expect(lookup).not.toHaveBeenCalled();
    expect(domain.enqueueLiveTransferCheck).toHaveBeenCalledWith(context, expect.objectContaining({ attempt: 3 }));
  });

  it("counts a conversation as answered only when it is still going at the next check", async () => {
    const talking = async () => ({ status: "in-progress", durationSeconds: null });
    await expect(check(talking)).resolves.toBe("waiting");
    expect(domain.enqueueLiveTransferCheck).toHaveBeenCalledWith(context, expect.objectContaining({ connected: true }));
    await expect(check(talking, { connected: true })).resolves.toBe("settled");
    expect(domain.settleLiveTransfer).toHaveBeenCalledWith(context, expect.objectContaining({ settlement: { kind: "answered" } }));
  });

  it("waits through a provider outage, then asks the team to check", async () => {
    const down = async () => { throw new Error("Twilio is down"); };
    await expect(check(down)).resolves.toBe("waiting");
    expect(domain.settleLiveTransfer).not.toHaveBeenCalled();
    await expect(check(down, { requestedAt: ago(11) })).resolves.toBe("settled");
    expect(domain.settleLiveTransfer).toHaveBeenCalledWith(context, expect.objectContaining({ settlement: { kind: "unconfirmed" } }));
  });

  it("asks the team to check when the phone provider isn't configured", async () => {
    expect(createTransferLookup(undefined, "TK1")).toBeUndefined();
    expect(createTransferLookup({ findTransferLeg: vi.fn() }, "")).toBeUndefined();
    await expect(check(undefined)).resolves.toBe("settled");
    expect(domain.settleLiveTransfer).toHaveBeenCalledWith(context, expect.objectContaining({ settlement: { kind: "unconfirmed" } }));
  });
});
