import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  controllers: 0,
  controllerOptions: [] as Array<Record<string, (...args: never[]) => unknown>>,
  snapshot: vi.fn(),
  loadCaller: vi.fn(),
  createAgent: vi.fn(() => ({})),
  recordProductEvent: vi.fn(async (..._args: unknown[]) => "event_1"),
  providerHangup: vi.fn(async (..._args: unknown[]) => undefined),
  refer: vi.fn(async (..._args: unknown[]) => undefined),
  prepareTransfer: vi.fn(async () => "preparing"),
  recordTransfer: vi.fn(async (..._args: unknown[]) => undefined),
  finishLiveCall: vi.fn(async (..._args: unknown[]) => false),
  controllerStart: vi.fn(async () => undefined),
  controllerCancel: vi.fn(),
  controllerClose: vi.fn(async (_options: Record<string, (...args: never[]) => unknown>) => undefined),
  saveTurn: vi.fn(async (..._args: unknown[]) => undefined),
  takeMessage: vi.fn(async (..._args: unknown[]) => ({ ok: true })),
  StartupError: class LiveCallStartupError extends Error {
    constructor(readonly reason: string, readonly errorCode?: string) { super(reason); }
  },
}));

vi.mock("@lobbystack/agent-core", () => ({
  ActionLedger: class {},
  createAgentModel: () => ({}),
  createReceptionistAgent: mocks.createAgent,
  LiveCallStartupError: mocks.StartupError,
  LiveCallController: class {
    constructor(options: Record<string, (...args: never[]) => unknown>) {
      mocks.controllers += 1;
      mocks.controllerOptions.push(options);
    }
    start() { return mocks.controllerStart(); }
    close() { return mocks.controllerClose(mocks.controllerOptions.at(-1)!); }
    cancelStartup() { mocks.controllerCancel(); }
  },
}));
vi.mock("@lobbystack/domain", () => ({
  getCachedBusinessSnapshot: mocks.snapshot,
  loadLiveCallForPricing: mocks.loadCaller,
  finishLiveCall: mocks.finishLiveCall,
  prepareLiveCallTransfer: mocks.prepareTransfer,
  recordLiveCallTransferResult: mocks.recordTransfer,
  LIVE_CALL_PROVIDER: "openai_live",
  recordProductEvent: mocks.recordProductEvent,
  saveLiveCallTurn: mocks.saveTurn,
  takeMessageForStaff: mocks.takeMessage,
}));
vi.mock("@lobbystack/jobs", () => ({ renewVoicePresenceGateway: vi.fn(async () => undefined), updateVoicePresence: vi.fn(async () => undefined) }));
vi.mock("openai", () => ({ default: class { live = { sessions: { hangup: mocks.providerHangup, refer: mocks.refer } }; } }));

import { actualLiveCallEnd, createLiveCallHandler, liveCallDrainMs, liveCallDrainWarning, parseAttachRequest, providerSeconds } from "./liveCalls";

function attachRequest(body: Record<string, unknown>): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { url: "/internal/live/attach", method: "POST", headers: { "x-internal-service-token": "token" } }) as unknown as IncomingMessage;
}

function response(): ServerResponse {
  let closeListener: (() => void) | undefined;
  const result = {
    writeHead: vi.fn(),
    end: vi.fn(),
    once: vi.fn((_event: string, listener: () => void) => { closeListener = listener; return result; }),
    off: vi.fn(() => result),
    destroyed: false,
    writableEnded: false,
    emitClose: () => { result.destroyed = true; closeListener?.(); },
  };
  return result as unknown as ServerResponse;
}

beforeEach(() => {
  mocks.controllers = 0;
  mocks.controllerOptions.length = 0;
  mocks.controllerStart.mockReset().mockResolvedValue(undefined);
  mocks.controllerCancel.mockReset();
  mocks.providerHangup.mockReset().mockResolvedValue(undefined);
  mocks.createAgent.mockClear();
  mocks.loadCaller.mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("createLiveCallHandler", () => {
  it("wires caller intent to the SIP policy and settles closure without claiming transfer success", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi", transferPolicy: { mode: "on_request", transferNumber: "+14155550123" } });
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    const call = { sessionId: "live_handoff", businessId: "biz_1", callId: "call_handoff", channel: "voice" };
    await handler.handle(attachRequest(call), response());
    const options = mocks.controllerOptions.at(-1)!;
    await expect(options.onHumanTransfer!()).resolves.toBe("submitted");
    expect(mocks.refer).toHaveBeenCalledWith("live_handoff", { target_uri: "tel:+14155550123" }, { timeout: 8_000, maxRetries: 0 });
    options.onClose!({ sessionId: call.sessionId, durationMs: 30_000, billedSeconds: 30, sessionConfirmedClosed: true, providerCallDisconnected: true, closeReason: "remote_hangup", delegations: [] } as never);
    await vi.waitFor(() => expect(mocks.finishLiveCall).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ end: "transfer_outcome_unknown", seconds: 30 })));
    expect(mocks.recordTransfer).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ result: "outcome_unknown" }));
  });

  it("uses the documented Live SIP hangup endpoint and logs the correlated accepted result", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi" });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    await handler.handle(attachRequest({ sessionId: "live_sip_end", businessId: "biz_1", callId: "call_sip_end", channel: "voice" }), response());
    const options = mocks.controllerOptions.at(-1)!;
    await options.onHangup!("caller_finished" as never);
    expect(mocks.providerHangup).toHaveBeenCalledWith("live_sip_end");
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"live.provider_hangup.requested"'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"live.provider_hangup.accepted"'));
    expect(log.mock.calls.map(([value]) => value).join("\n")).toContain('"callId":"call_sip_end"');
    log.mockRestore();
  });

  it("does not treat an accepted request or an unconfirmed local close as SIP disconnection", () => {
    expect(actualLiveCallEnd({ closeReason: "close_requested", providerHangupOutcome: "unconfirmed", sessionConfirmedClosed: false, providerCallDisconnected: false }, "caller_finished", "voice")).toBe("connection_lost");
    expect(actualLiveCallEnd({ closeReason: "close_requested", providerHangupOutcome: "failed", sessionConfirmedClosed: true, providerCallDisconnected: false }, "caller_finished", "voice")).toBe("connection_lost");
  });

  it("records SIP disconnection only after a terminal Live close confirms an accepted hangup", () => {
    expect(actualLiveCallEnd({ closeReason: "close_requested", providerHangupOutcome: "accepted", sessionConfirmedClosed: true, providerCallDisconnected: true }, "caller_finished", "voice")).toBe("caller_finished");
    expect(actualLiveCallEnd({ closeReason: "remote_hangup", providerHangupOutcome: "not_requested", sessionConfirmedClosed: true, providerCallDisconnected: true }, "caller_finished", "voice")).toBe("caller_hung_up");
  });

  it("recovers trusted Caller ID from the tenant-scoped call record when SIP does not provide a valid number", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi" });
    mocks.loadCaller.mockResolvedValue({ startedAt: new Date(), callerPhone: "+14165550100" });
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    await handler.handle(attachRequest({ sessionId: "live_caller_id", businessId: "biz_1", callId: "call_caller_id", channel: "voice" }), response());
    expect(mocks.loadCaller).toHaveBeenCalledWith({ db: {} }, { businessId: "biz_1", callId: "call_caller_id" });
    expect(mocks.createAgent).toHaveBeenCalledWith(expect.objectContaining({ context: expect.objectContaining({ callerPhone: "+14165550100" }) }));
  });

  it("opens one sideband when two attaches for a session overlap", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    let release!: (value: unknown) => void;
    mocks.snapshot.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    const body = { sessionId: "live_1", businessId: "biz_1", callId: "call_1", channel: "voice" };
    const first = handler.handle(attachRequest(body), response());
    const second = handler.handle(attachRequest(body), response());
    await new Promise((resolve) => setTimeout(resolve, 10));
    release({ businessId: "biz_1", greeting: "Hi" });
    await Promise.all([first, second]);
    expect(mocks.controllers).toBe(1);
    expect(handler.activeCalls()).toBe(1);
  });

  it("does not acknowledge attach until controller startup has succeeded", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi" });
    let release!: () => void;
    mocks.controllerStart.mockReturnValueOnce(new Promise<undefined>((resolve) => { release = () => resolve(undefined); }));
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    const res = response();
    const attachBody = { sessionId: "live_ready", businessId: "biz_1", callId: "call_ready", channel: "voice" };
    const pending = handler.handle(attachRequest(attachBody), res);
    await vi.waitFor(() => expect(mocks.controllers).toBeGreaterThan(0));
    const duplicateResponse = response();
    const duplicate = handler.handle(attachRequest(attachBody), duplicateResponse);
    await Promise.resolve();
    expect(res.writeHead).not.toHaveBeenCalled();
    expect(duplicateResponse.writeHead).not.toHaveBeenCalled();
    release();
    await Promise.all([pending, duplicate]);
    expect(res.writeHead).toHaveBeenCalledWith(202, { "content-type": "application/json" });
    expect(duplicateResponse.writeHead).toHaveBeenCalledWith(202, { "content-type": "application/json" });
  });

  it("cancels sideband startup when the Admin attach request disconnects", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi" });
    let failStartup!: () => void;
    mocks.controllerStart.mockReturnValueOnce(new Promise<undefined>((_resolve, reject) => { failStartup = () => reject(new mocks.StartupError("sideband_connection_failed", "attach_request_cancelled")); }));
    mocks.controllerCancel.mockImplementationOnce(() => failStartup());
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    const res = response() as ServerResponse & { emitClose: () => void };
    const pending = handler.handle(attachRequest({ sessionId: "live_cancelled", businessId: "biz_1", callId: "call_cancelled", channel: "voice" }), res);
    await vi.waitFor(() => expect(mocks.controllers).toBeGreaterThan(0));
    res.emitClose();
    await pending;
    expect(mocks.controllerCancel).toHaveBeenCalledOnce();
    expect(handler.activeCalls()).toBe(0);
  });

  it("returns a retryable startup failure instead of accepting a silent call", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi" });
    mocks.controllerStart.mockRejectedValueOnce(new mocks.StartupError("greeting_start_failed", "greeting_audio_timeout"));
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    const res = response();
    await handler.handle(attachRequest({ sessionId: "live_silent", businessId: "biz_1", callId: "call_silent", channel: "voice" }), res);
    expect(res.writeHead).toHaveBeenCalledWith(503, { "content-type": "application/json" });
    expect(handler.activeCalls()).toBe(0);
  });
});

describe("live call latency telemetry", () => {
  async function startCall() {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    mocks.snapshot.mockResolvedValue({ businessId: "biz_1", greeting: "Hi" });
    mocks.recordProductEvent.mockClear();
    const handler = createLiveCallHandler({ domain: { db: {} as never } });
    await handler.handle(attachRequest({ sessionId: "live_2", businessId: "biz_1", callId: "call_2", channel: "web_voice", conversationId: "conv_2", callerPhone: "+14165550100" }), response());
    return mocks.controllerOptions.at(-1)!;
  }

  const delegation = { delegationId: "del_1", offsetMs: 4_000, transcriptWaitMs: 12, agentMs: 1_800, totalMs: 1_812, tools: ["getBusinessHours", "getBusinessHours"], answer: "We're open until 5.", failed: false };

  it("records voice.delegation_completed with timings and tool names only", async () => {
    const options = await startCall();
    options.onDelegation!(delegation as never);

    expect(mocks.recordProductEvent).toHaveBeenCalledWith({ db: {} }, {
      name: "voice.delegation_completed",
      businessId: "biz_1",
      distinctId: "system:business:biz_1",
      actorType: "worker",
      properties: { callId: "call_2", channel: "web_voice", provider: "openai_live", conversationId: "conv_2", agentMs: 1_800, totalMs: 1_812, tools: ["getBusinessHours"], toolCount: 2, failed: false },
    });
    expect(JSON.stringify(mocks.recordProductEvent.mock.calls)).not.toMatch(/open until|4165550100/);
  });

  it("records one voice.call_latency_recorded summary when the call closes", async () => {
    mocks.finishLiveCall.mockResolvedValueOnce(true);
    const options = await startCall();
    options.onClose!({
      sessionId: "live_2",
      durationMs: 60_000,
      delegations: [delegation, { ...delegation, delegationId: "del_2", totalMs: 3_000, failed: true }, { ...delegation, delegationId: "del_3", totalMs: 900 }],
      latency: { firstSpeechMs: 1_100, greetedFirst: true, answerGapsMs: [700, 400, 2_500, 900], speechSource: "audio" },
    } as never);
    await vi.waitFor(() => expect(mocks.finishLiveCall).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.recordProductEvent).toHaveBeenCalledWith({ db: {} }, expect.objectContaining({
      name: "voice.call_latency_recorded",
      businessId: "biz_1",
      properties: {
        callId: "call_2",
        channel: "web_voice",
        provider: "openai_live",
        conversationId: "conv_2",
        greetingMs: 1_100,
        firstSpeechMs: 1_100,
        greetedFirst: true,
        speechTimingSource: "audio",
        answerCount: 4,
        answerP50Ms: 700,
        answerP90Ms: 2_500,
        answerMaxMs: 2_500,
        delegationCount: 3,
        delegationFailedCount: 1,
        delegationP50TotalMs: 1_812,
        delegationMaxTotalMs: 3_000,
        durationMs: 60_000,
      },
    }));
  });

  it("skips the latency summary when a late re-attach finds the call already finished", async () => {
    mocks.finishLiveCall.mockResolvedValueOnce(false);
    const options = await startCall();
    options.onClose!({ sessionId: "live_2", durationMs: 1_000, delegations: [] } as never);
    await vi.waitFor(() => expect(mocks.finishLiveCall).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.recordProductEvent).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ name: "voice.call_latency_recorded" }));
  });

  it("never lets a telemetry failure reach the call", async () => {
    mocks.finishLiveCall.mockResolvedValueOnce(true);
    const options = await startCall();
    mocks.recordProductEvent.mockRejectedValueOnce(new Error("database unavailable"));
    mocks.recordProductEvent.mockImplementationOnce(() => { throw new Error("database unavailable"); });
    expect(() => options.onDelegation!(delegation as never)).not.toThrow();
    expect(() => options.onClose!({ sessionId: "live_2", durationMs: 1_000, delegations: [] } as never)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe("providerSeconds", () => {
  it("uses the seconds OpenAI reported", () => {
    expect(providerSeconds({ billedSeconds: 42, durationMs: 41_000 }, "web_voice")).toBe(42);
    expect(providerSeconds({ billedSeconds: 15, durationMs: 800 }, "web_voice")).toBe(15);
  });

  it("assumes OpenAI's 15-second WebRTC minimum when the report never arrived", () => {
    expect(providerSeconds({ durationMs: 5_472 }, "web_voice")).toBe(15);
    expect(providerSeconds({ durationMs: 90_000 }, "web_voice")).toBe(90);
  });

  it("uses the measured length for a phone call without a report", () => {
    expect(providerSeconds({ durationMs: 5_472 }, "voice")).toBe(5.472);
  });
});

describe("parseAttachRequest", () => {
  it("keeps only the fields the worker trusts", () => {
    expect(parseAttachRequest(JSON.stringify({ sessionId: "live_1", businessId: "biz_1", callId: "call_1", channel: "web_voice", intakeOnly: "yes", maxDurationMs: -1 })))
      .toEqual({ sessionId: "live_1", businessId: "biz_1", callId: "call_1", channel: "web_voice" });
  });
});

describe("calls the AI can't finish alone", () => {
  async function attached(body: Record<string, unknown> = {}) {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("OPENAI_API_KEY", "key");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    mocks.takeMessage.mockClear();
    mocks.snapshot.mockResolvedValue({ greeting: "Thanks for calling Northside. How can I help?", transferPolicy: { mode: "never" }, hours: [], closures: [], timezone: "UTC" });
    const handler = createLiveCallHandler({ domain: {} as never });
    await handler.handle(attachRequest({ sessionId: "live_help", businessId: "business_1", callId: "call_1", channel: "voice", callerPhone: "+14155550100", ...body }), response());
    return { handler, options: mocks.controllerOptions.at(-1)! as unknown as { greeting: string; onEmergency: (event: unknown) => void; onAgentUnavailable: () => Promise<boolean> } };
  }

  it("adds the AI and recording notice to every greeting", async () => {
    expect((await attached()).options.greeting).toBe("Thanks for calling Northside. I'm an AI assistant, and this call is recorded. How can I help?");
    expect((await attached({ sessionId: "live_callback", greetingOverride: "Returning your call." })).options.greeting).toContain("this call is recorded");
  });

  it("sends the team an urgent message for an emergency", async () => {
    const { options } = await attached();
    options.onEmergency({ kind: "gas", callerText: "I smell gas" });
    await vi.waitFor(() => expect(mocks.takeMessage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ callId: "call_1", urgency: "urgent", callbackPhone: "+14155550100", message: expect.stringContaining("I smell gas") })));
  });

  it("saves a callback without the AI, and admits it when it can't", async () => {
    const { options } = await attached();
    await expect(options.onAgentUnavailable()).resolves.toBe(true);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.takeMessage.mockClear().mockRejectedValue(new Error("database down"));
    vi.useFakeTimers();
    try {
      const saved = options.onAgentUnavailable();
      await vi.advanceTimersByTimeAsync(4_250);
      await expect(saved).resolves.toBe(false);
      expect(mocks.takeMessage).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
      mocks.takeMessage.mockReset().mockResolvedValue({ ok: true });
    }
  });

  it("only waits for calls when Railway allows time for it", () => {
    expect(liveCallDrainMs({})).toBe(0);
    expect(liveCallDrainMs({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "5" })).toBe(0);
    expect(liveCallDrainMs({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "600" })).toBe(585_000);
  });

  it("warns in production when a deploy would cut calls off", () => {
    const production = { NODE_ENV: "production", LIVE_PROTOTYPE_ENABLED: "true" };
    expect(liveCallDrainWarning(production)).toContain("immediately");
    expect(liveCallDrainWarning(production)).toContain("RAILWAY_DEPLOYMENT_DRAINING_SECONDS to at least 1815");
    expect(liveCallDrainWarning({ ...production, RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "60" })).toContain("after 45 seconds");
    expect(liveCallDrainWarning({ ...production, RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "1830" })).toBeUndefined();
    expect(liveCallDrainWarning({ LIVE_PROTOTYPE_ENABLED: "true" })).toBeUndefined();
  });

  it("logs that warning when it starts", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("RAILWAY_DEPLOYMENT_DRAINING_SECONDS", undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    createLiveCallHandler({ domain: {} as never });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("live.drain.too_short"));
    warn.mockRestore();
  });

  it("refuses new calls while shutting down", async () => {
    const { handler } = await attached({ sessionId: "live_before" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.controllerOptions.length = 0;
    void handler.closeAll(50).catch(() => undefined);
    const refused = response();
    await handler.handle(attachRequest({ sessionId: "live_after", businessId: "business_1", callId: "call_2", channel: "voice" }), refused);
    expect(refused.writeHead).toHaveBeenCalledWith(503, expect.anything());
    expect(mocks.controllerOptions).toHaveLength(0);
  });
});

describe("saving a call", () => {
  async function attached(body: Record<string, unknown> = {}) {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("OPENAI_API_KEY", "key");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.saveTurn.mockReset().mockResolvedValue(undefined);
    mocks.finishLiveCall.mockReset().mockResolvedValue(true);
    mocks.takeMessage.mockReset().mockResolvedValue({ ok: true });
    mocks.snapshot.mockResolvedValue({ businessId: "business_1", greeting: "Hi", transferPolicy: { mode: "never" } });
    const handler = createLiveCallHandler({ domain: {} as never });
    await handler.handle(attachRequest({ sessionId: "live_save", businessId: "business_1", callId: "call_1", channel: "voice", callerPhone: "+14155550100", ...body }), response());
    return { handler, options: mocks.controllerOptions.at(-1)! };
  }
  const closed = { sessionId: "live_save", durationMs: 30_000, billedSeconds: 30, sessionConfirmedClosed: true, providerCallDisconnected: true, closeReason: "remote_hangup", delegations: [] } as never;

  it("saves turns one at a time, and all of them before the call is finished", async () => {
    const { options } = await attached();
    const releases: Array<() => void> = [];
    mocks.saveTurn.mockImplementation(async () => await new Promise<undefined>((resolve) => { releases.push(() => resolve(undefined)); }));
    options.onTurn!({ sequence: 1, speaker: "caller", text: "My number is 415 555" } as never);
    options.onTurn!({ sequence: 1, speaker: "caller", text: "My number is 415 555 0100." } as never);
    options.onClose!(closed);
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(mocks.saveTurn).toHaveBeenCalledTimes(1);
    releases[0]!();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(mocks.saveTurn).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ sequence: 1, text: "My number is 415 555 0100." }));
    expect(mocks.finishLiveCall).not.toHaveBeenCalled();
    releases[1]!();
    await vi.waitFor(() => expect(mocks.finishLiveCall).toHaveBeenCalledOnce());
  });

  it("repeats writes a database blip refused, under a key that saves them once", async () => {
    const { options } = await attached();
    vi.useFakeTimers();
    try {
      const refused = new Error("connection terminated");
      mocks.saveTurn.mockRejectedValueOnce(refused);
      mocks.takeMessage.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
      mocks.finishLiveCall.mockRejectedValueOnce(refused).mockRejectedValueOnce(refused).mockRejectedValueOnce(refused);
      options.onTurn!({ sequence: 1, speaker: "caller", text: "I smell gas" } as never);
      options.onEmergency!({ kind: "gas", callerText: "I smell gas" } as never);
      options.onClose!(closed);
      await vi.advanceTimersByTimeAsync(5_000);
    } finally {
      vi.useRealTimers();
    }
    expect(mocks.saveTurn).toHaveBeenCalledTimes(2);
    expect(mocks.takeMessage).toHaveBeenCalledTimes(3);
    expect(mocks.takeMessage).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ dedupeKey: "call:call_1:emergency" }));
    expect(mocks.finishLiveCall).toHaveBeenCalledTimes(4);
    await expect(mocks.finishLiveCall.mock.results.at(-1)!.value).resolves.toBe(true);
  });
});

describe("attaches that fail without a provider fault", () => {
  it.each([
    ["caller_hung_up", undefined, 0],
    ["sideband_connection_failed", "worker_shutting_down", 0],
    ["sideband_connection_failed", "attach_request_cancelled", 0],
    ["greeting_start_failed", "greeting_audio_timeout", 1],
  ])("reports %s (%s) as %i provider failures", async (reason, errorCode, failures) => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("OPENAI_API_KEY", "key");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.snapshot.mockResolvedValue({ businessId: "business_1", greeting: "Hi" });
    mocks.controllerStart.mockRejectedValueOnce(new mocks.StartupError(reason, errorCode));
    const onProviderFailure = vi.fn(async () => undefined);
    const handler = createLiveCallHandler({ domain: {} as never, onProviderFailure });
    const res = response();
    await handler.handle(attachRequest({ sessionId: "live_early", businessId: "business_1", callId: "call_1", channel: "voice" }), res);
    expect(onProviderFailure).toHaveBeenCalledTimes(failures);
    expect(JSON.parse(vi.mocked(res.end).mock.calls[0]![0] as string)).toMatchObject({ error: "voice_startup_failed", reason });
  });
});

describe("a deploy during a call", () => {
  it("waits for the cut call to be saved as dropped", async () => {
    vi.stubEnv("LIVE_PROTOTYPE_ENABLED", "true");
    vi.stubEnv("OPENAI_API_KEY", "key");
    vi.stubEnv("INTERNAL_SERVICE_TOKEN", "token");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.snapshot.mockResolvedValue({ businessId: "business_1", greeting: "Hi" });
    let saved = false;
    mocks.finishLiveCall.mockReset().mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      saved = true;
      return true;
    });
    mocks.controllerClose.mockImplementationOnce(async (options) => {
      options.onClose!({ sessionId: "live_cut", durationMs: 30_000, sessionConfirmedClosed: false, providerCallDisconnected: false, closeReason: "sideband_closed", delegations: [] } as never);
      return undefined;
    });
    const handler = createLiveCallHandler({ domain: {} as never });
    await handler.handle(attachRequest({ sessionId: "live_cut", businessId: "business_1", callId: "call_1", channel: "voice" }), response());
    await handler.closeAll(0);
    expect(saved).toBe(true);
    expect(mocks.finishLiveCall).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ callId: "call_1", end: "connection_lost", closing: false }));
  });
});
