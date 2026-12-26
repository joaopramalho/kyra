import { readdirSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { EVALUATION_CLIPS, EVALUATION_SCENARIOS, evaluationScenario } from "@lobbystack/shared";

const domain = vi.hoisted(() => ({ getCachedBusinessSnapshot: vi.fn(), startLiveWebCall: vi.fn(), finishLiveCall: vi.fn() }));
vi.mock("@lobbystack/domain", async (original) => ({ ...await original<object>(), ...domain }));
vi.mock("@lobbystack/agent-core", async (original) => ({ ...await original<object>(), buildTestCallSessionConfig: () => ({ model: "gpt-live-1" }) }));

import { createEvaluationCaller, loadEvaluationClips } from "./evaluationCaller";

const scenario = evaluationScenario("goodbye")!;
function setup(attach = vi.fn(async () => undefined)) {
  const listeners = new Map<string, (event: never) => void>();
  const send = vi.fn((event: Record<string, unknown>) => { if (event.type === "session.start") listeners.get("session.started")!({ session: { id: "live_1" } } as never); });
  const caller = createEvaluationCaller({ domain: {} as never, attach, pick: async () => null, openSocket: () => ({ on: (type, listener) => listeners.set(type, listener), send, close: () => undefined }) });
  return { caller, attach, send, listeners };
}

beforeEach(() => {
  vi.clearAllMocks();
  domain.getCachedBusinessSnapshot.mockResolvedValue({});
  domain.startLiveWebCall.mockResolvedValue({ callId: "call_1", conversationId: "conversation_1", maxDurationMs: 60_000 });
  domain.finishLiveCall.mockResolvedValue(undefined);
});

it("has one recording for every line, and no line without a use", () => {
  const files = readdirSync(new URL("../evaluation-audio/", import.meta.url)).sort();
  expect(files).toEqual(Object.keys(EVALUATION_CLIPS).map((id) => `${id}.ulaw`).sort());
  for (const [id, audio] of loadEvaluationClips()) {
    const seconds = audio.length / 8_000;
    expect(seconds, id).toBeGreaterThan(0.5);
    expect(seconds, id).toBeLessThan(10);
  }
  const used = new Set(EVALUATION_SCENARIOS.flatMap((item) => [item.opening, item.interruption?.clip, ...item.clips]));
  expect(Object.keys(EVALUATION_CLIPS).filter((id) => !used.has(id as never))).toEqual([]);
});

it("puts the receptionist on an unbilled call and hands back the result once", async () => {
  const { caller, attach, listeners } = setup();
  expect(await caller.placeCall({ businessId: "b", scenario, maxSeconds: 60 })).toEqual({ callId: "call_1" });
  expect(domain.startLiveWebCall).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sessionId: "live_1", billable: false, sessionPurpose: "evaluation" }));
  expect(attach).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "live_1", callId: "call_1", channel: "web_voice", callerPhone: "+13055550188" }));
  expect(caller.readCall("call_1")).toEqual({ state: "pending" });
  expect(caller.readCall("another")).toEqual({ state: "lost" });
  listeners.get("session.closed")!({} as never);
  await vi.waitFor(() => expect(caller.readCall("call_1")).toMatchObject({ state: "done", endedBecause: "receptionist_or_network" }));
});

it("closes the session and the record when the receptionist can't join", async () => {
  const { caller, send } = setup(vi.fn(async () => { throw new Error("no"); }));
  await expect(caller.placeCall({ businessId: "b", scenario, maxSeconds: 60 })).rejects.toMatchObject({ code: "receptionist_unavailable" });
  expect(send).toHaveBeenCalledWith({ type: "session.close" });
  expect(domain.finishLiveCall).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ callId: "call_1", end: "setup_failed" }));
});

it("stops the run for a client without a published setup", async () => {
  domain.getCachedBusinessSnapshot.mockResolvedValue(null);
  await expect(setup().caller.placeCall({ businessId: "b", scenario, maxSeconds: 60 })).rejects.toMatchObject({ code: "client_not_ready", stopsRun: true });
});
