import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn(), persist: vi.fn(), enqueue: vi.fn() }));
vi.mock("@lobbystack/domain", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadUnsavedLiveRecording: mocks.load,
  persistCallRecording: mocks.persist,
  enqueueLiveRecording: mocks.enqueue,
}));

import { handleJob } from "./handlers";

const body = new Uint8Array([1, 2, 3]);
const download = vi.fn();
const storage = { putObject: vi.fn() };
const businessId = randomUUID();

const run = (payload: Record<string, unknown> = {}, dependencies: Record<string, unknown> = {}) => handleJob(
  { jobId: randomUUID(), type: "call.saveRecording", queue: "bulk", businessId, payload: { callId: "call_1", durationMs: 58_400, attempt: 0, ...payload }, trace: {}, idempotencyKey: randomUUID(), scheduled: false },
  { domain: { db: undefined as never }, storage, liveRecordings: { download }, ...dependencies } as never,
);
const failure = (status?: number) => Object.assign(new Error("unavailable"), status === undefined ? {} : { status });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.load.mockResolvedValue({ sessionId: "live_1" });
  mocks.persist.mockResolvedValue("object_1");
  mocks.enqueue.mockResolvedValue(undefined);
  download.mockResolvedValue(body);
});

describe("call.saveRecording", () => {
  it("copies the session's recording into storage", async () => {
    await expect(run()).resolves.toEqual({ status: "completed", entityId: "call_1" });
    expect(download).toHaveBeenCalledExactlyOnceWith("live_1");
    expect(mocks.persist).toHaveBeenCalledWith(expect.anything(), { businessId, callId: "call_1", durationMs: 58_400, contentType: "audio/wav", body }, storage);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("does nothing when the recording is already saved", async () => {
    mocks.load.mockResolvedValue(null);
    await expect(run()).resolves.toMatchObject({ status: "skipped" });
    expect(download).not.toHaveBeenCalled();
  });

  it.each([404, 409, 429, 503, undefined])("queues another look after %s", async (status) => {
    download.mockRejectedValue(failure(status));
    await expect(run({ attempt: 4 })).resolves.toMatchObject({ status: "completed" });
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith(expect.anything(), { businessId, callId: "call_1", durationMs: 58_400, attempt: 5, delayMs: 60_000 });
  });

  it("queues another look when storage fails", async () => {
    mocks.persist.mockRejectedValue(new Error("storage down"));
    await run();
    expect(mocks.enqueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ attempt: 1 }));
  });

  it("stops at once when OpenAI refuses, and after two hours when it never appears", async () => {
    download.mockRejectedValue(failure(403));
    await expect(run()).resolves.toMatchObject({ status: "skipped" });
    download.mockRejectedValue(failure(404));
    await expect(run({ attempt: 9 })).resolves.toMatchObject({ status: "skipped" });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("fails the job when an outage outlasts every attempt", async () => {
    download.mockRejectedValue(failure(503));
    await expect(run({ attempt: 9 })).rejects.toThrow("unavailable");
  });

  it("is skipped without an OpenAI key", async () => {
    await expect(run({}, { liveRecordings: undefined })).resolves.toMatchObject({ status: "skipped" });
  });
});
