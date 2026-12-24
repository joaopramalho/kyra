import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { attachWorkerToLiveSession } from "./live-prototype";

const attach = { sessionId: "live_test", businessId: "biz_test", callId: "call_test", channel: "voice" as const };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("attachWorkerToLiveSession", () => {
  it("sends an internal request ID and does not expose credentials", async () => {
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "private-internal-token");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 202 }));
    await expect(attachWorkerToLiveSession(attach)).resolves.toBeUndefined();
    const [url, init] = fetch.mock.calls[0]!;
    const headers = new Headers(init?.headers);
    expect(url).toContain("/internal/live/attach");
    expect(headers.get("x-internal-service-token")).toBe("private-internal-token");
    expect(headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    expect(String(init?.body)).not.toContain("private-internal-token");
  });

  it("preserves only allowlisted startup diagnostics from a failed Worker", async () => {
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "private-internal-token");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ reason: "greeting_start_failed", errorCode: "greeting_audio_timeout" }), { status: 503 }));
    await expect(attachWorkerToLiveSession(attach)).rejects.toMatchObject({ status: 503, reason: "greeting_start_failed", code: "greeting_audio_timeout", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i) });
  });

  it("retains request correlation on a timeout without exposing the transport error", async () => {
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "private-internal-token");
    vi.spyOn(globalThis, "fetch").mockRejectedValue(Object.assign(new Error("secret-bearing transport body"), { name: "TimeoutError" }));
    await expect(attachWorkerToLiveSession(attach)).rejects.toMatchObject({ reason: "worker_attach_transport_failed", code: "worker_attach_timeout", requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i) });
  });

  describe("while the worker is being replaced", () => {
    const refused = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    const stopping = () => new Response(JSON.stringify({ reason: "sideband_connection_failed", errorCode: "worker_shutting_down" }), { status: 503 });
    beforeEach(() => {
      vi.stubEnv("INTERNAL_SERVICE_TOKEN", "private-internal-token");
      vi.useFakeTimers();
    });
    afterEach(() => { vi.useRealTimers(); });

    it("hands the call to the next worker", async () => {
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(stopping()).mockRejectedValueOnce(refused()).mockResolvedValueOnce(new Response("{}", { status: 202 }));
      const attached = expect(attachWorkerToLiveSession(attach)).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_500);
      await attached;
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it("gives up after a few seconds", async () => {
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw refused(); });
      const attached = expect(attachWorkerToLiveSession(attach)).rejects.toMatchObject({ reason: "worker_attach_transport_failed", code: "worker_connection_refused" });
      await vi.advanceTimersByTimeAsync(2_500);
      await attached;
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    it.each([
      ["a timeout", async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }],
      ["a dropped connection", async () => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) }); }],
      ["a failed greeting", async () => new Response(JSON.stringify({ reason: "greeting_start_failed" }), { status: 503 })],
    ])("never repeats %s, which may have reached the caller", async (_name, respond) => {
      const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(respond);
      await expect(attachWorkerToLiveSession(attach)).rejects.toThrow();
      expect(fetch).toHaveBeenCalledOnce();
    });
  });
});
