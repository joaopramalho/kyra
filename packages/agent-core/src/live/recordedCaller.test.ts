import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { evaluationScenario, EVALUATION_CLIPS, type EvaluationClipId } from "@lobbystack/shared";

import { RecordedCaller, type PrimarySocket } from "./recordedCaller";

const SPEECH = 0x20;
/** One second for every line, each filled with its own byte so the test can tell what was played. */
const ids = Object.keys(EVALUATION_CLIPS) as EvaluationClipId[];
const clips = new Map(ids.map((id, index) => [id, Buffer.alloc(8_000, index + 1)]));

function setup(scenarioId: string, pick = vi.fn(async (): Promise<EvaluationClipId | null> => null), maxSeconds = 240) {
  const listeners = new Map<string, Array<(event: never) => void>>();
  const sent: Array<Record<string, unknown>> = [];
  const emit = (type: string, event: unknown = {}) => { for (const listener of listeners.get(type) ?? []) listener(event as never); };
  const socket: PrimarySocket = {
    on: (type, listener) => listeners.set(type, [...listeners.get(type) ?? [], listener]),
    send: (event) => { sent.push(event); if (event.type === "session.start") emit("session.started", { session: { id: "live_1" } }); },
    close: vi.fn(),
  };
  const caller = new RecordedCaller({ socket, session: { model: "gpt-live-1" }, scenario: evaluationScenario(scenarioId)!, clips, pick, maxSeconds });
  const audio = () => Buffer.concat(sent.filter((event) => event.type === "session.input_audio.append").map((event) => Buffer.from(event.audio as string, "base64")));
  /** The receptionist speaks for a while, in real time. */
  const say = async (text: string, ms: number) => {
    emit("session.output_transcript.delta", { delta: text });
    for (let done = 0; done < ms; done += 100) {
      emit("session.output_audio.delta", { delta: Buffer.alloc(800, SPEECH).toString("base64") });
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  const played = (id: EvaluationClipId) => audio().filter((byte) => byte === ids.indexOf(id) + 1).length;
  return { caller, pick, sent, emit, say, audio, played, socket };
}

describe("RecordedCaller", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("speaks in turn, in real time, and hangs up after saying goodbye", async () => {
    const pick = vi.fn(async (): Promise<EvaluationClipId | null> => "goodbye");
    const { caller, sent, say, audio, played, emit } = setup("price_question", pick);
    expect(await caller.start()).toBe("live_1");
    expect(sent[0]).toMatchObject({ type: "session.start", session: { audio: { format: { type: "audio/pcmu", rate: 8_000 } } } });

    await say("Hello, how can I help?", 3_000);
    expect(played("open_price")).toBe(0);
    // Silence streamed between replies must not count as the receptionist talking.
    for (let i = 0; i < 30; i += 1) { emit("session.output_audio.delta", { delta: Buffer.alloc(800, 0xff).toString("base64") }); await vi.advanceTimersByTimeAsync(100); }
    expect(played("open_price")).toBe(8_000);

    await say("It depends on the job.", 2_000);
    expect(pick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(played("goodbye")).toBe(8_000);
    // Exactly as much audio as time has passed: no gaps and no rush.
    expect(audio().length).toBe(11_000 * 8);

    await say("Goodbye!", 1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await caller.finished).toMatchObject({ endedBecause: "caller_hung_up", transcript: [
      { speaker: "receptionist", text: "Hello, how can I help?" }, { speaker: "caller", text: EVALUATION_CLIPS.open_price },
      { speaker: "receptionist", text: "It depends on the job." }, { speaker: "caller", text: EVALUATION_CLIPS.goodbye },
      { speaker: "receptionist", text: "Goodbye!" },
    ] });
  });

  it("keeps listening when told to wait, and drops a line the receptionist talked over", async () => {
    let answer: (line: EvaluationClipId | null) => void = () => undefined;
    const pick = vi.fn(async () => await new Promise<EvaluationClipId | null>((resolve) => { answer = resolve; }));
    const { caller, say, played } = setup("booking_full_address", pick);
    await caller.start();
    await say("Hello!", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await say("Let me check.", 1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    answer(null);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(pick).toHaveBeenCalledTimes(1);
    await say("I have nine o'clock.", 1_000);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(pick).toHaveBeenCalledTimes(2);
    await say("Or ten.", 500);
    answer("accept_time");
    await vi.advanceTimersByTimeAsync(200);
    expect(played("accept_time")).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pick).toHaveBeenCalledTimes(3);
    answer("accept_time");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(played("accept_time")).toBe(8_000);
    caller.hangUp();
  });

  it("interrupts once, while the receptionist is talking", async () => {
    const pick = vi.fn(async (): Promise<EvaluationClipId | null> => "accept_time");
    const { caller, say, played } = setup("changes_mind", pick);
    await caller.start();
    await say("Hello!", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await say("Nine on Monday?", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(played("another_day")).toBe(0);
    await say("Great, I'll book Monday at nine for you now.", 3_000);
    expect(played("another_day")).toBe(8_000);
    await say("Tuesday then.", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await say("Booked.", 3_000);
    expect(played("another_day")).toBe(8_000);
    caller.hangUp();
  });

  it("never hangs up when the test is whether the receptionist does", async () => {
    const { caller, say, emit, pick } = setup("goodbye", vi.fn(async (): Promise<EvaluationClipId | null> => "bye_bye"));
    await caller.start();
    await say("Hello!", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await say("Nine to five.", 1_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pick).toHaveBeenCalledTimes(1);
    emit("session.closed");
    expect(await caller.finished).toMatchObject({ endedBecause: "receptionist_or_network" });
  });

  it("says nothing in the silence test and stops at the time limit", async () => {
    const { caller, say, audio, pick } = setup("silence", undefined, 20);
    await caller.start();
    await say("Hello? Anyone there?", 1_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await caller.finished).toMatchObject({ endedBecause: "time_limit", durationSeconds: 20 });
    expect(audio().every((byte) => byte === 0xff)).toBe(true);
    expect(pick).not.toHaveBeenCalled();
  });

  it("gives up when the next line can't be picked", async () => {
    const { caller, say } = setup("price_question", vi.fn(async () => { throw new Error("down"); }));
    await caller.start();
    await say("Hello!", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await say("Yes?", 1_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await caller.finished).toMatchObject({ endedBecause: "caller_failed" });
  });

  it("reports a session OpenAI refuses", async () => {
    const listeners = new Map<string, (event: never) => void>();
    const caller = new RecordedCaller({ socket: { on: (type, listener) => listeners.set(type, listener), send: () => undefined, close: () => undefined }, session: { model: "gpt-live-1" }, scenario: evaluationScenario("goodbye")!, clips, pick: async () => null, maxSeconds: 10 });
    const started = caller.start();
    listeners.get("error")!(new Error("Could not connect", { cause: new Error("Unexpected server response: 401") }) as never);
    await expect(started).rejects.toMatchObject({ code: "provider_refused" });
  });

  it("answers soon after waiting for nothing, and lets the session confirm the hangup", async () => {
    const pick = vi.fn(async (): Promise<EvaluationClipId | null> => "goodbye").mockResolvedValueOnce(null);
    const { caller, say, emit, socket } = setup("price_question", pick);
    await caller.start();
    await say("Hello!", 1_000);
    await vi.advanceTimersByTimeAsync(3_000);
    await say("Anything else?", 1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(pick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pick).toHaveBeenCalledTimes(2);
    await say("Goodbye!", 1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await caller.finished).toMatchObject({ endedBecause: "caller_hung_up" });
    expect(socket.close).not.toHaveBeenCalled();
    emit("session.closed");
    expect(socket.close).toHaveBeenCalledOnce();
  });
});
