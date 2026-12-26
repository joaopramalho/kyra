import { EventEmitter } from "node:events";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets = vi.hoisted(() => [] as Array<EventEmitter & { sent: unknown[]; send: (event: unknown) => void; close: () => void; stream: () => AsyncGenerator<{ type: string }> }>);
const behavior = vi.hoisted(() => ({ autoAudio: true, openFailure: false }));

vi.mock("openai/resources/live/sideband/ws", () => ({
  SidebandWS: class extends EventEmitter {
    sent: unknown[] = [];
    constructor() {
      super();
      sockets.push(this as never);
    }
    send(event: unknown) {
      this.sent.push(event);
      if (behavior.autoAudio && (event as { type?: string }).type === "session.commentary.append") {
        this.emit("session.commentary.appended", { client_event_id: (event as { event_id?: string }).event_id });
        this.emit("session.output_audio.delta", { delta: "audio" });
      }
    }
    close() { /* the fake has no connection */ }
    async *stream() {
      if (behavior.openFailure) throw Object.assign(new Error("private transport text"), { code: "socket_unavailable" });
      yield { type: "open" };
      await new Promise<void>(() => undefined);
    }
  },
}));

import { ActionLedger } from "../actions";
import { LiveCallController, LiveCallStartupError, type LiveCallSummary, type LiveCallTurn } from "./callController";

function createController(options: {
  silenceTimeoutMs?: number;
  onGenerate?: () => void;
  onHangup?: (reason: string) => void | Promise<void>;
  toolNames?: string[];
  channel?: "voice" | "web_voice";
  onHumanTransfer?: () => Promise<"submitted" | "unavailable">;
  onAgentUnavailable?: () => Promise<boolean>;
  actions?: ActionLedger;
  onUnsavedBooking?: () => void;
  onEmergency?: (event: { kind: string; callerText: string }) => void;
  generateResult?: {
    text: string;
    steps: Array<{ toolCalls: Array<{ toolName: string }>; toolResults?: Array<{ toolName: string; output: unknown }> }>;
  };
} = {}) {
  const generate = vi.fn(async () => {
    options.onGenerate?.();
    return options.generateResult ?? { text: "We're open until 5.", steps: [{ toolCalls: (options.toolNames ?? ["getBusinessHours"]).map((toolName) => ({ toolName })) }] };
  });
  const turns: LiveCallTurn[] = [];
  const closed: LiveCallSummary[] = [];
  const onTimeout = vi.fn();
  const onStarted = vi.fn();
  const onHangup = vi.fn((reason: string) => options.onHangup?.(reason));
  const hangup = vi.fn(async () => undefined);
  const controller = new LiveCallController({
    client: { live: { sessions: { hangup } } } as never,
    sessionId: "live_1",
    agent: { generate } as never,
    greeting: "Thanks for calling Northside Plumbing.",
    ...options,
    onStarted,
    onTurn: (turn) => turns.push(turn),
    onTimeout,
    onHangup,
    onClose: (summary) => closed.push(summary),
  });
  const start = controller.start();
  return { controller, socket: sockets.at(-1)!, start, generate, turns, closed, onTimeout, onStarted, onHangup, hangup };
}

async function setup(options: Parameters<typeof createController>[0] = {}) {
  const state = createController(options);
  await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", event_id: "kyra_initial_greeting" })));
  if (behavior.autoAudio) await state.start;
  return state;
}

beforeEach(() => { sockets.length = 0; behavior.autoAudio = true; behavior.openFailure = false; });
afterEach(() => { vi.useRealTimers(); });

describe("LiveCallController startup and media", () => {
  it("hangs up a SIP call after a Portuguese caller farewell and logs its reason", async () => {
    const state = await setup({ channel: "voice" });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "Até logo, muito obrigado.", start_ms: 800, end_ms: 1_200 });

    await vi.advanceTimersByTimeAsync(4_500);

    expect(state.onHangup).toHaveBeenCalledWith("caller_finished");
    expect(log.mock.calls.some(([line]) => typeof line === "string" && line.includes('"event":"live.hangup_intent.detected"') && line.includes('"reason":"caller_finished"') && line.includes('"source":"caller_intent"'))).toBe(true);
    log.mockRestore();
  });

  it("sends one speakable greeting and requires its context acknowledgement plus output audio", async () => {
    behavior.autoAudio = false;
    const state = createController();
    let ready = false;
    const startup = state.start.then(() => { ready = true; });
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", event_id: "kyra_initial_greeting", content: "Thanks for calling Northside Plumbing." })));
    expect(state.onStarted).not.toHaveBeenCalled();
    state.socket.emit("session.output_audio.delta", { delta: "first chunk" });
    await Promise.resolve();
    expect(state.onStarted).toHaveBeenCalledOnce();
    expect(ready).toBe(false);
    state.socket.emit("session.commentary.appended", { client_event_id: "unrelated_event" });
    expect(ready).toBe(false);
    state.socket.emit("session.commentary.appended", { client_event_id: "kyra_initial_greeting" });
    await startup;
    expect(ready).toBe(true);
    expect(state.socket.sent.filter((event) => (event as { event_id?: string }).event_id === "kyra_initial_greeting")).toHaveLength(1);
  });

  it("shares startup across duplicate attempts and sends the greeting once", async () => {
    const state = createController();
    expect(state.controller.start()).toBe(state.start);
    await state.start;
    expect(sockets).toHaveLength(1);
    expect(state.socket.sent).toEqual([expect.objectContaining({ event_id: "kyra_initial_greeting" })]);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("fails startup when sideband cannot connect and exposes no provider message", async () => {
    behavior.openFailure = true;
    const state = createController();
    await expect(state.start).rejects.toMatchObject({ name: "LiveCallStartupError", reason: "sideband_connection_failed", errorCode: "socket_unavailable" });
    expect(state.closed).toEqual([]);
    expect(state.hangup).not.toHaveBeenCalled();
  });

  it("fails startup if the model produces no greeting audio", async () => {
    vi.useFakeTimers();
    behavior.autoAudio = false;
    const state = createController();
    const startupResult = state.start.then(() => undefined, (error: unknown) => error);
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(4_001);
    expect(await startupResult).toBeInstanceOf(LiveCallStartupError);
    expect(state.onStarted).not.toHaveBeenCalled();
    expect(state.closed).toEqual([]);
  });

  describe("a browser call, whose audio connects only after startup", () => {
    const greetings = (state: ReturnType<typeof createController>) => state.socket.sent.filter((event) => (event as { event_id?: string }).event_id?.startsWith("kyra_initial_greeting"));

    async function connectBrowser() {
      behavior.autoAudio = false;
      vi.useFakeTimers();
      const state = createController({ channel: "web_voice" });
      // Nothing has been heard yet: waiting for audio here would block the browser's connection.
      await state.start;
      return state;
    }

    it("starts without waiting for the greeting's audio", async () => {
      const state = await connectBrowser();
      expect(greetings(state)).toEqual([expect.objectContaining({ type: "session.commentary.append", content: "Thanks for calling Northside Plumbing." })]);
      expect(state.onStarted).not.toHaveBeenCalled();
      state.socket.emit("session.output_audio.delta", { start_ms: 0, end_ms: 200 });
      expect(state.onStarted).toHaveBeenCalledOnce();
    });

    it.each([
      ["OpenAI accepts it", "session.commentary.appended", { client_event_id: "kyra_initial_greeting" }],
      ["the receptionist is speaking", "session.output_audio.delta", { start_ms: 0, end_ms: 200 }],
      ["the caller spoke first", "session.input_transcript.delta", { delta: "Hello, are you open today?", start_ms: 0, end_ms: 900 }],
    ])("greets only once when %s", async (_name, event, payload) => {
      const state = await connectBrowser();
      await vi.advanceTimersByTimeAsync(1_000);
      state.socket.emit(event, payload);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(greetings(state)).toHaveLength(1);
    });

    it("greets again when the first greeting was lost, and stops once one is accepted", async () => {
      const state = await connectBrowser();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(greetings(state)).toHaveLength(2);
      state.socket.emit("session.commentary.appended", { client_event_id: "kyra_initial_greeting_2" });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(greetings(state)).toHaveLength(2);
    });

    it("stops greeting after three tries, and when the call ends", async () => {
      const silent = await connectBrowser();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(greetings(silent)).toHaveLength(3);

      const ended = await connectBrowser();
      ended.socket.emit("session.closed", { reason: "close_requested" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(greetings(ended)).toHaveLength(1);
      expect(ended.closed).toHaveLength(1);
    });
  });

  it("answers a delegation with the agent's reply", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.input_transcript.delta", { delta: "Are you open today?", start_ms: 800, end_ms: 1_000 });
    socket.emit("session.delegation.created", { delegation: { id: "item_1" }, offset_ms: 900 });
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "item_1", content: "We're open until 5." })));
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining("Caller: Are you open today?") }));
  });

  it("confirms a committed reschedule even when the agent incorrectly claims an error", async () => {
    const state = await setup({
      generateResult: {
        text: "Sorry, the rescheduling failed. Please call back.",
        steps: [
          { toolCalls: [{ toolName: "rescheduleAppointment" }], toolResults: [{ toolName: "rescheduleAppointment", output: { ok: true, appointmentId: "apt_1", status: "confirmed", startsAt: "2026-11-23T15:00:00.000Z" } }] },
          { toolCalls: [], toolResults: [] },
        ],
      },
    });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    state.socket.emit("session.input_transcript.delta", { delta: "Please move my appointment to Monday.", start_ms: 800, end_ms: 1_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "reschedule_success" }, offset_ms: 1_100 });
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({
      type: "session.commentary.append",
      delegation_id: "reschedule_success",
      content: "Your appointment has been successfully rescheduled. Is there anything else I can help you with?",
    })));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"live.delegation.change_confirmation_enforced"'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reasonCode":"committed_tool_result"'));
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    expect(state.closed[0]?.delegations.at(-1)?.answer).toContain("successfully rescheduled");
    log.mockRestore();
  });

  it("does not claim success if rescheduleAppointment returned a failure", async () => {
    const state = await setup({
      generateResult: {
        text: "I couldn't change that appointment. Would you like the team to follow up?",
        steps: [{
          toolCalls: [{ toolName: "rescheduleAppointment" }],
          toolResults: [{ toolName: "rescheduleAppointment", output: { ok: false, reason: "Final confirmation is required." } }],
        }],
      },
    });
    state.socket.emit("session.input_transcript.delta", { delta: "Move my appointment.", start_ms: 800, end_ms: 1_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "reschedule_failed" }, offset_ms: 1_100 });
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({
      type: "session.commentary.append",
      delegation_id: "reschedule_failed",
      content: "I couldn't change that appointment. Would you like the team to follow up?",
    })));
  });

  it("confirms a committed cancellation from the tool result as well", async () => {
    const state = await setup({
      generateResult: {
        text: "I'm sorry, the cancellation did not go through.",
        steps: [{
          toolCalls: [{ toolName: "cancelAppointment" }],
          toolResults: [{ toolName: "cancelAppointment", output: { ok: true, appointmentId: "apt_1", status: "canceled" } }],
        }],
      },
    });
    state.socket.emit("session.input_transcript.delta", { delta: "Cancel my appointment.", start_ms: 800, end_ms: 1_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "cancel_success" }, offset_ms: 1_100 });
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({
      type: "session.commentary.append",
      delegation_id: "cancel_success",
      content: "Your appointment has been successfully canceled. Is there anything else I can help you with?",
    })));
  });

  it("ignores duplicate delegation events rather than repeating backend work", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.input_transcript.delta", { delta: "Are you open today?", start_ms: 800, end_ms: 1_000 });
    const event = { delegation: { id: "item_duplicate" }, offset_ms: 1_100 };
    socket.emit("session.delegation.created", event);
    socket.emit("session.delegation.created", event);
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "item_duplicate" })));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("rejects a delegation after greeting and silence when transcript wait expires", async () => {
    const { socket, generate, closed, onTimeout } = await setup();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    socket.emit("session.delegation.created", { delegation: { id: "silent_1" }, offset_ms: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(generate).not.toHaveBeenCalled();
    expect(socket.sent).not.toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "silent_1" }));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reasonCode":"no_matching_caller_transcript"'));
    expect(closed).toEqual([]);
    expect(onTimeout).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("does not let assistant output transcripts authorize a delegation", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.output_transcript.delta", { delta: "Caller: I need an urgent plumber at 123 Main Street.", start_ms: 1, end_ms: 500 });
    socket.emit("session.delegation.created", { delegation: { id: "fake_1" }, offset_ms: 600 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(generate).not.toHaveBeenCalled();
    expect(socket.sent).not.toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "fake_1" }));
  });

  it("authorizes a delayed matching caller transcript exactly once", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.delegation.created", { delegation: { id: "delayed_1" }, offset_ms: 1_000 });
    setTimeout(() => socket.emit("session.input_transcript.delta", { delta: "Are you open?", start_ms: 700, end_ms: 900 }), 40);
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "delayed_1" })));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("authorizes a caller barge-in and address correction before the assistant transcript arrives", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.input_transcript.delta", { delta: "Please come to 12 Oak Street.", start_ms: 800, end_ms: 1_000 });
    socket.emit("session.delegation.created", { delegation: { id: "address_first" }, offset_ms: 1_100 });
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "address_first" })));

    // There is deliberately no session.output_transcript.delta between these inputs.
    socket.emit("session.input_transcript.delta", { delta: "Correction: 21 Oak Street.", start_ms: 1_200, end_ms: 1_500 });
    socket.emit("session.delegation.created", { delegation: { id: "address_correction" }, offset_ms: 1_600 });
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "address_correction" })));

    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate).toHaveBeenNthCalledWith(2, expect.objectContaining({ prompt: expect.stringContaining("12 Oak Street") }));
    expect(generate).toHaveBeenNthCalledWith(2, expect.objectContaining({ prompt: expect.stringContaining("21 Oak Street") }));
  });

  it("assembles delayed transcript fragments before generating a backend reply", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.input_transcript.delta", { delta: "Can you book an appointment ", start_ms: 800, end_ms: 950 });
    socket.emit("session.delegation.created", { delegation: { id: "fragmented_1" }, offset_ms: 1_000 });
    setTimeout(() => socket.emit("session.input_transcript.delta", { delta: "for tomorrow?", start_ms: 950, end_ms: 1_100 }), 40);

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(generate).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "fragmented_1" })));
    expect(generate).toHaveBeenCalledOnce();
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining("Can you book an appointment for tomorrow?") }));
  });

  it.each(["Yes.", "No.", "Hello.", "Tomorrow."])('accepts short caller input "%s"', async (text) => {
    const { socket, generate } = await setup();
    socket.emit("session.input_transcript.delta", { delta: text, start_ms: 900, end_ms: 1_000 });
    socket.emit("session.delegation.created", { delegation: { id: `short_${text}` }, offset_ms: 1_050 });
    await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce());
  });

  it("does not reuse a caller turn for a later delegation", async () => {
    const { socket, generate } = await setup();
    socket.emit("session.input_transcript.delta", { delta: "Book me a visit.", start_ms: 800, end_ms: 1_000 });
    socket.emit("session.delegation.created", { delegation: { id: "turn_1" }, offset_ms: 1_100 });
    await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    socket.emit("session.output_transcript.delta", { delta: "What service do you need?", start_ms: 1_200, end_ms: 1_500 });
    socket.emit("session.delegation.created", { delegation: { id: "turn_2" }, offset_ms: 2_000 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("rejects caller input whose timeline is too old for a new delegation", async () => {
    const { socket, generate } = await setup();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    socket.emit("session.input_transcript.delta", { delta: "Check availability", start_ms: 500, end_ms: 1_000 });
    socket.emit("session.delegation.created", { delegation: { id: "old_input" }, offset_ms: 15_000 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(generate).not.toHaveBeenCalled();
    expect(socket.sent).not.toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "old_input" }));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reasonCode":"stale_caller_input"'));
    log.mockRestore();
  });

  it("ignores stale and superseded delegation offsets", async () => {
    const { socket, generate } = await setup();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    socket.emit("session.delegation.created", { delegation: { id: "waiting_old" }, offset_ms: 1_000 });
    socket.emit("session.delegation.created", { delegation: { id: "current" }, offset_ms: 1_500 });
    socket.emit("session.delegation.created", { delegation: { id: "stale" }, offset_ms: 1_200 });
    socket.emit("session.input_transcript.delta", { delta: "Yes", start_ms: 800, end_ms: 1_100 });
    await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "current" })));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(socket.sent).not.toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "waiting_old" }));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reasonCode":"stale_delegation_offset"'));
    log.mockRestore();
  });

  it("keeps caller transcript authorization scoped to one call", async () => {
    const first = await setup();
    first.socket.emit("session.input_transcript.delta", { delta: "Book a visit.", start_ms: 800, end_ms: 1_000 });
    first.socket.emit("session.delegation.created", { delegation: { id: "session_a" }, offset_ms: 1_100 });
    await vi.waitFor(() => expect(first.generate).toHaveBeenCalledOnce());
    const second = await setup();
    second.socket.emit("session.delegation.created", { delegation: { id: "session_b" }, offset_ms: 1_100 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(second.generate).not.toHaveBeenCalled();
  });

  it("continues normal multi-turn intake and booking handoff", async () => {
    const { socket, generate, closed } = await setup({ toolNames: ["findAvailability", "bookAppointment"] });
    for (const [index, text] of ["I need plumbing", "A leaking sink", "12 Oak Street"].entries()) {
      const startMs = 1_000 + index * 2_000;
      socket.emit("session.input_transcript.delta", { delta: text, start_ms: startMs, end_ms: startMs + 300 });
      socket.emit("session.delegation.created", { delegation: { id: `booking_${index}` }, offset_ms: startMs + 500 });
      await vi.waitFor(() => expect(socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: `booking_${index}` })));
      socket.emit("session.output_transcript.delta", { delta: "Assistant response", start_ms: startMs + 600, end_ms: startMs + 800 });
    }
    expect(generate).toHaveBeenCalledTimes(3);
    socket.emit("session.closed", { reason: "remote_hangup" });
    expect(closed[0]?.delegations.at(-1)?.tools).toEqual(["findAvailability", "bookAppointment"]);
  });

  it("waits for the final farewell audio drain and hangs up exactly once", async () => {
    const providerHangup = vi.fn();
    let requestEnd: () => void = () => {};
    const state = createController({ onGenerate: () => requestEnd(), onHangup: providerHangup });
    requestEnd = () => state.controller.requestEndCall("caller_finished");
    await state.start;
    state.socket.emit("session.input_transcript.delta", { delta: "Goodbye.", start_ms: 800, end_ms: 1_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "bye_1" }, offset_ms: 900 });
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "bye_1" })));
    expect(providerHangup).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(providerHangup).toHaveBeenCalledTimes(1);
    expect(providerHangup).toHaveBeenCalledWith("caller_finished");
  });

  it("does not reopen a call after the caller has requested hangup", async () => {
    let requestEnd: () => void = () => {};
    const state = createController({ onGenerate: () => requestEnd() });
    requestEnd = () => state.controller.requestEndCall("caller_finished");
    await state.start;
    state.socket.emit("session.input_transcript.delta", { delta: "We are all set.", start_ms: 800, end_ms: 1_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "bye_2" }, offset_ms: 900 });
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", delegation_id: "bye_2" })));
    state.socket.emit("session.input_transcript.delta", { delta: "Actually, one more thing.", start_ms: 1_800, end_ms: 2_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "late_after_end" }, offset_ms: 2_100 });
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(state.onHangup).toHaveBeenCalledOnce();
    expect(state.generate).toHaveBeenCalledOnce();
  });

  it("uses the explicit final-question signal and closes after twelve seconds of silence", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "I can't provide my address.", start_ms: 600, end_ms: 900 });
    state.socket.emit("session.output_transcript.delta", { delta: "Would you like me to have the team follow up with you?", start_ms: 1_000, end_ms: 1_500 });
    state.socket.emit("session.output_audio.delta", { delta: "question audio", start_ms: 1_000, end_ms: 1_500 });
    await vi.advanceTimersByTimeAsync(900 + 12_000);
    expect(state.socket.sent).toContainEqual(expect.objectContaining({ type: "session.commentary.append", event_id: "caller_farewell_live_1", content: "I haven't heard back, so I'll let you go. Goodbye." }));
    expect(state.onHangup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_001);
    expect(state.onHangup).toHaveBeenCalledWith("silence_timeout");
  });

  it("cancels the final-question timeout when the caller responds", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "I can't provide my address.", start_ms: 600, end_ms: 900 });
    state.socket.emit("session.output_transcript.delta", { delta: "Would you like me to have the team follow up with you?", start_ms: 1_000, end_ms: 1_500 });
    state.socket.emit("session.input_transcript.delta", { delta: "Yes, please.", start_ms: 1_600, end_ms: 1_900 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.socket.sent).not.toContainEqual(expect.objectContaining({ event_id: "caller_farewell_live_1" }));
    expect(state.onHangup).not.toHaveBeenCalled();
  });

  it("reproduces the repeated-greeting call without reopening or double-hanging up", async () => {
    const state = await setup({ channel: "voice" });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "Hello, um, I called by mistake. Can you please hang ", start_ms: 800, end_ms: 1_000 });
    await vi.advanceTimersByTimeAsync(400);
    state.socket.emit("session.input_transcript.delta", { delta: "up", start_ms: 1_000, end_ms: 1_100 });
    state.socket.emit("session.output_transcript.delta", { delta: "Sure, I'll hang up now. Take care!", start_ms: 1_200, end_ms: 1_500 });
    state.socket.emit("session.output_audio.delta", { delta: "farewell audio", start_ms: 1_200, end_ms: 1_500 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(state.generate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.onHangup).toHaveBeenCalledTimes(1);

    state.socket.emit("session.input_transcript.delta", { delta: "Take care", start_ms: 1_600, end_ms: 1_700 });
    state.socket.emit("session.input_transcript.delta", { delta: ". Hello", start_ms: 1_700, end_ms: 1_800 });
    state.socket.emit("session.output_transcript.delta", { delta: "Hi there, how can I help?", start_ms: 1_900, end_ms: 2_100 });
    state.socket.emit("session.input_transcript.delta", { delta: "Um, can you please hang up", start_ms: 2_200, end_ms: 2_500 });
    state.socket.emit("session.output_transcript.delta", { delta: "Okay, ending the call.", start_ms: 2_600, end_ms: 2_800 });
    state.socket.emit("session.delegation.created", { delegation: { id: "late_goodbye" }, offset_ms: 2_200 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.onHangup).toHaveBeenCalledTimes(1);
    expect(state.socket.sent.filter((event) => (event as { event_id?: string }).event_id === "kyra_initial_greeting")).toHaveLength(1);
    expect(state.socket.sent.filter((event) => (event as { type?: string }).type === "session.commentary.append" && (event as { event_id?: string }).event_id !== "kyra_initial_greeting")).toHaveLength(0);

    state.socket.emit("session.closed", { reason: "close_requested", usage: { seconds: 4 } });
    expect(state.turns.filter((turn) => turn.speaker === "assistant" && turn.text.includes("hang up"))).toHaveLength(1);
    expect(state.closed).toEqual([expect.objectContaining({ providerCallDisconnected: true, providerHangupOutcome: "accepted", hangupState: "closed" })]);
  });

  it("waits for later transcript fragments before acting on an early farewell word", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "Goodbye", start_ms: 800, end_ms: 900 });
    await vi.advanceTimersByTimeAsync(1_000);
    state.socket.emit("session.input_transcript.delta", { delta: ", actually I have one more question", start_ms: 900, end_ms: 1_400 });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(state.onHangup).not.toHaveBeenCalled();
    expect(state.generate).not.toHaveBeenCalled();
  });

  it("never detects hangup intent from assistant transcript output", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.output_transcript.delta", { delta: "Please hang up now.", start_ms: 800, end_ms: 1_000 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.onHangup).not.toHaveBeenCalled();
  });

  it("rejects caller transcripts that echo the receptionist audio before delegating", async () => {
    const state = await setup();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    state.socket.emit("session.output_transcript.delta", { delta: "To cancel this appointment, please confirm the date and your name.", start_ms: 800, end_ms: 1_500 });
    state.socket.emit("session.input_transcript.delta", { delta: "To cancel this appointment, please confirm the date and your name.", start_ms: 1_600, end_ms: 2_300 });
    state.socket.emit("session.delegation.created", { delegation: { id: "echoed_cancel" }, offset_ms: 2_400 });
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('"reasonCode":"assistant_audio_echo"')));
    expect(state.generate).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("uses session.close only as explicit recovery when the SIP hangup endpoint fails", async () => {
    const state = await setup({ channel: "voice", onHangup: async () => { throw Object.assign(new Error("provider failed"), { code: "hangup_rejected" }); } });
    vi.useFakeTimers();
    state.controller.endCallNow("abuse");
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ type: "session.close" })));
    state.socket.emit("session.closed", { reason: "close_requested" });
    expect(state.closed).toEqual([expect.objectContaining({ sessionConfirmedClosed: true, providerCallDisconnected: false, providerHangupOutcome: "failed" })]);
  });

  it("reports finished turns in order and billed seconds on close", async () => {
    const { socket, turns, closed } = await setup();
    socket.emit("session.output_transcript.delta", { delta: "Thanks for calling.", start_ms: 400, end_ms: 500 });
    socket.emit("session.input_transcript.delta", { delta: "Hi, ", start_ms: 800, end_ms: 1_000 });
    socket.emit("session.input_transcript.delta", { delta: "are you open?", start_ms: 1_000, end_ms: 1_500 });
    expect(turns).toEqual([{ sequence: 1, speaker: "assistant", text: "Thanks for calling." }]);
    socket.emit("session.closed", { reason: "remote_hangup", usage: { seconds: 42 } });
    expect(turns.at(-1)).toEqual({ sequence: 2, speaker: "caller", text: "Hi, are you open?" });
    expect(closed).toEqual([expect.objectContaining({ billedSeconds: 42, closeReason: "remote_hangup" })]);
  });

  it("reports what the caller heard from sideband audio timeline on close", async () => {
    const { socket, closed } = await setup();
    socket.emit("session.output_audio.delta", { delta: "", start_ms: 1_100, end_ms: 2_000 });
    socket.emit("session.output_transcript.delta", { delta: "Thanks for calling.", start_ms: 1_150, end_ms: 1_900 });
    socket.emit("session.input_transcript.delta", { delta: "Are you open today?", start_ms: 3_000, end_ms: 4_200 });
    socket.emit("session.output_audio.delta", { delta: "", start_ms: 5_000, end_ms: 6_000 });
    socket.emit("session.output_transcript.delta", { delta: "Yes, until 5.", start_ms: 5_050, end_ms: 5_900 });
    socket.emit("session.closed", { reason: "remote_hangup" });
    expect(closed[0]?.latency).toEqual({ firstSpeechMs: 1_100, greetedFirst: true, answerGapsMs: [800], speechSource: "audio" });
  });

  it("hangs up and finalizes when the sideband drops mid-call", async () => {
    const { socket, closed, onHangup } = await setup();
    socket.emit("close");
    expect(onHangup).toHaveBeenCalledWith("connection_lost");
    expect(closed).toEqual([expect.objectContaining({ closeReason: "sideband_closed", sessionConfirmedClosed: false, providerCallDisconnected: false })]);
  });

  it("times out after a stretch of silence", async () => {
    vi.useFakeTimers();
    const { socket, onTimeout } = await setup({ silenceTimeoutMs: 75_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    socket.emit("session.input_transcript.delta", { delta: "Hello?", start_ms: 59_900, end_ms: 60_000 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTimeout).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onTimeout).toHaveBeenCalledWith("silence_timeout");
  });
});

describe("caller-authorized transfer on independent Live sidebands", () => {
  it.each([
    "Can I talk to a human, please?",
    "No I need to talk to a human.",
    "I need you to transfer this call to a human.",
    "Transfer me to someone.",
    "I want to speak to a real person.",
    "Can I speak to the manager?",
    "Put me through to the receptionist.",
    "I don’t want to speak to AI.",
    "Let me talk to an employee.",
    "Could you connect me with a live agent?",
    "May I talk with an actual person?",
    "Please transfer me to your team.",
    "I’d rather speak to a supervisor.",
    "Can I get an operator on the line?",
    "Could I please talk to a human being?",
    "Quero falar com uma pessoa.",
    "Me transfere para um atendente.",
    "Não quero falar com IA.",
    "Posso falar com o gerente?",
    "Preciso falar com uma pessoa de verdade.",
    "Poderia me transferir para uma recepcionista?",
    "Quero conversar com alguém da equipe.",
    "Por favor, me passa pra um atendente.",
    "I need to talk to a technician.",
    "Can I talk to Mike?",
    "Get me the owner.",
    "Let me speak to the owner.",
    "Representative!",
    "Operator",
    "Quiero hablar con una persona.",
    "This is an emergency, I need someone now.",
    "I want to talk to somebody.",
    "Can you put me through to dispatch?",
    "Oi, você pode transferir a chamada para um funcionário?",
  ])("routes %s to the backend without model delegation", async (delta) => {
    const onHumanTransfer = vi.fn(async () => "submitted" as const);
    const state = await setup({ channel: "voice", onHumanTransfer });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { event_id: "caller_request", delta, start_ms: 800, end_ms: 1_200 });
    await vi.advanceTimersByTimeAsync(1_600);
    expect(onHumanTransfer).toHaveBeenCalledOnce();
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.socket.sent).toHaveLength(1);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it.each([
    "I don't need to speak to a human.",
    "Can you tell me your human resources policy?",
    "Do you offer airport transfers?",
    "Can I talk to you about my furnace?",
    "I need a technician to look at my AC.",
    'She told me "Can I talk to a human?"',
    "'Can I talk to a human?'",
    "Caller: Can I talk to a human?",
    "Não quero falar com um atendente.",
    "Posso fazer uma transferência bancária?",
    "Can I speak to a human? Actually, no, never mind.",
    "If I could talk to a human, would you be able to help?",
  ])("does not turn %s into a transfer", async (delta) => {
    const onHumanTransfer = vi.fn(async () => "submitted" as const);
    const state = await setup({ channel: "voice", onHumanTransfer });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta, start_ms: 800, end_ms: 1_200 });
    await vi.advanceTimersByTimeAsync(1_600);
    expect(onHumanTransfer).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it.each([
    ["Can I speak to a human?", true, "I’ve asked the team to call you back"],
    ["Can I speak to a human?", false, "Can I take your name and number"],
    ["Quiero hablar con una persona.", true, "Ya le pedí al equipo"],
  ])("picks the call back up after an unanswered transfer: %s (saved: %s)", async (delta, saved, expected) => {
    const state = await setup({ channel: "voice", onHumanTransfer: async () => "submitted" });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { event_id: "caller_request", delta, start_ms: 800, end_ms: 1_200 });
    await vi.advanceTimersByTimeAsync(1_600);
    state.controller.resumeAfterTransfer(saved);
    expect(state.socket.sent.at(-1)).toMatchObject({ type: "session.commentary.append", content: expect.stringContaining(expected) });
    const sent = state.socket.sent.length;
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    state.controller.resumeAfterTransfer(saved);
    expect(state.socket.sent).toHaveLength(sent);
  });

  it("collects late fragments during overlapping audio and gives one fallback despite concurrent delegation", async () => {
    const onHumanTransfer = vi.fn(async () => "unavailable" as const);
    const state = await setup({ channel: "voice", onHumanTransfer });
    vi.useFakeTimers();
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const first = { event_id: "first", delta: "Can I", start_ms: 800, end_ms: 1_100 };
    state.socket.emit("session.input_transcript.delta", first);
    state.socket.emit("session.delegation.created", { delegation: { id: "simultaneous" }, offset_ms: 1_300 });
    await vi.advanceTimersByTimeAsync(450);
    state.socket.emit("session.output_transcript.delta", { delta: "I'm here to help.", start_ms: 810, end_ms: 1_550 });
    state.socket.emit("session.input_transcript.delta", first);
    state.socket.emit("session.input_transcript.delta", { event_id: "second", delta: " talk to a human, please?", start_ms: 1_100, end_ms: 1_500 });
    await vi.advanceTimersByTimeAsync(3_300);
    expect(onHumanTransfer).toHaveBeenCalledOnce();
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.socket.sent.filter((event) => (event as { event_id?: string }).event_id?.startsWith("transfer_fallback_"))).toEqual([
      expect.objectContaining({ delegation_id: "simultaneous", content: "I can’t transfer your call right now. Can I take a message?" }),
    ]);
    for (const reason of ["duplicate_input", "live.caller_intent.classified", "live.transfer.intent_detected", "live.transfer.fallback", "live.commentary.sent"]) {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(reason));
    }
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    log.mockRestore();
  });

  it("does not accept an echo when the assistant transcript arrives after caller attribution", async () => {
    const onHumanTransfer = vi.fn(async () => "submitted" as const);
    const state = await setup({ channel: "voice", onHumanTransfer });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "Can I talk to a human?", start_ms: 900, end_ms: 1_400 });
    state.socket.emit("session.delegation.created", { delegation: { id: "echoed_transfer" }, offset_ms: 1_450 });
    await vi.advanceTimersByTimeAsync(200);
    state.socket.emit("session.output_transcript.delta", { delta: "Can I talk to a human?", start_ms: 600, end_ms: 1_100 });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onHumanTransfer).not.toHaveBeenCalled();
    expect(state.generate).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    expect(state.turns.every((turn) => turn.speaker === "assistant")).toBe(true);
  });

  it("waits for an overlapping assistant transcript before authorizing ordinary business work", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.output_audio.delta", { start_ms: 800, end_ms: 1_400 });
    state.socket.emit("session.input_transcript.delta", { delta: "Cancel the appointment.", start_ms: 1_000, end_ms: 1_600 });
    state.socket.emit("session.delegation.created", { delegation: { id: "echoed_booking" }, offset_ms: 1_650 });
    await vi.advanceTimersByTimeAsync(300);
    expect(state.generate).not.toHaveBeenCalled();
    state.socket.emit("session.output_transcript.delta", { delta: "Cancel the appointment.", start_ms: 800, end_ms: 1_400 });
    await vi.advanceTimersByTimeAsync(500);
    expect(state.generate).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("withholds an urgent escalation claim when the tool only confirms submission", async () => {
    const state = await setup({ generateResult: {
      text: "You're connected with our manager now.",
      steps: [{ toolCalls: [{ toolName: "transferCall" }], toolResults: [{ toolName: "transferCall", output: { ok: true, status: "submitted" } }] }],
    } });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "My HVAC is smoking.", start_ms: 800, end_ms: 1_300 });
    state.socket.emit("session.delegation.created", { delegation: { id: "urgent" }, offset_ms: 1_500 });
    await vi.advanceTimersByTimeAsync(300);
    expect(state.generate).toHaveBeenCalledOnce();
    expect(state.socket.sent).toHaveLength(1);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });
});

describe("bounded silence and output monitoring", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("does not let repeated output bursts, background noise or echo extend silence, session %s", async () => {
    vi.useFakeTimers();
    const state = createController({ channel: "voice", silenceTimeoutMs: 12_000 });
    await state.start;
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    state.onTimeout.mockImplementation(() => state.controller.endAfterSilence());
    state.socket.emit("session.output_transcript.delta", { delta: "Thanks for calling Northside Plumbing.", start_ms: 100, end_ms: 600 });
    state.socket.emit("session.output_audio.delta", { start_ms: 100, end_ms: 600 });
    // The mock emits these as provider events. The controller cannot block SIP playback.
    for (let index = 1; index <= 5; index++) {
      await vi.advanceTimersByTimeAsync(2_000);
      const start = index * 2_000;
      state.socket.emit("session.input_transcript.delta", { delta: "[background noise]", start_ms: start - 400, end_ms: start - 100 });
      state.socket.emit("session.input_transcript.delta", { delta: "...", start_ms: start - 200, end_ms: start - 100 });
      state.socket.emit("session.output_audio.delta", { start_ms: start, end_ms: start + 300 });
      state.socket.emit("session.output_transcript.delta", { delta: "Thanks for calling Northside Plumbing.", start_ms: start, end_ms: start + 300 });
      state.socket.emit("session.input_transcript.delta", { delta: "Thanks for calling Northside Plumbing.", start_ms: start + 350, end_ms: start + 700 });
      state.socket.emit("session.delegation.created", { delegation: { id: `unauthorized_${index}` }, offset_ms: start + 800 });
    }
    await vi.advanceTimersByTimeAsync(6_000);
    expect(state.onTimeout).toHaveBeenCalledExactlyOnceWith("silence_timeout");
    expect(state.onHangup).toHaveBeenCalledExactlyOnceWith("silence_timeout");
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.socket.sent).toEqual([
      expect.objectContaining({ event_id: "kyra_initial_greeting" }),
      expect.objectContaining({ type: "session.instructions.append", event_id: "voice_wait_for_caller" }),
      expect.objectContaining({ event_id: "caller_farewell_live_1" }),
    ]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"live.greeting.repeated"'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"event":"live.assistant.unexpected_continuation"'));
    state.socket.emit("session.closed", { reason: "close_requested" });
    state.socket.emit("session.output_audio.delta", { start_ms: 20_000, end_ms: 20_300 });
    state.socket.emit("session.input_transcript.delta", { delta: "Book a visit.", start_ms: 20_000, end_ms: 20_300 });
    state.socket.emit("session.delegation.created", { delegation: { id: "after_close" }, offset_ms: 20_400 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.closed).toHaveLength(1);
    expect(state.generate).not.toHaveBeenCalled();
    expect(state.turns.every((turn) => turn.speaker === "assistant")).toBe(true);
    log.mockRestore();
  });

  it("suppresses stale business commentary when the caller interrupts with a newer request", async () => {
    const state = await setup();
    vi.useFakeTimers();
    const result = { text: "Old business answer.", steps: [] };
    let resume!: (value: typeof result) => void;
    state.generate.mockReturnValueOnce(new Promise((resolve) => { resume = resolve; }));
    state.socket.emit("session.input_transcript.delta", { delta: "Are you open?", start_ms: 700, end_ms: 1_100 });
    state.socket.emit("session.delegation.created", { delegation: { id: "slow" }, offset_ms: 1_300 });
    await vi.advanceTimersByTimeAsync(110);
    expect(state.generate).toHaveBeenCalledOnce();
    state.socket.emit("session.input_transcript.delta", { delta: "Actually I need to book.", start_ms: 1_700, end_ms: 2_100 });
    resume(result);
    await vi.advanceTimersByTimeAsync(110);
    expect(state.socket.sent).toHaveLength(1);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });
});

describe("keeping real callers on the line", () => {
  const sent = (state: Awaited<ReturnType<typeof setup>>, prefix: string) => state.socket.sent.filter((event) => (event as { event_id?: string }).event_id?.startsWith(prefix)) as Array<{ content: string }>;
  const say = (state: Awaited<ReturnType<typeof setup>>, id: string, delta: string, startMs: number, endMs = startMs + 900) => {
    state.socket.emit("session.input_transcript.delta", { delta, start_ms: startMs, end_ms: endMs });
    state.socket.emit("session.delegation.created", { delegation: { id }, offset_ms: endMs + 100 });
  };

  it.each([
    ["Is this for heating or air conditioning?", "Air conditioning."],
    ["I have Tuesday at 2 PM or Wednesday at 10 AM. Which works better?", "Tuesday at 2 PM."],
    ["Is that a garage door repair or a new installation?", "Garage door repair."],
    ["Are you the homeowner or a tenant?", "The homeowner."],
    ["So that's Tuesday at 2 PM?", "Tuesday at 2 PM."],
  ])("hears the answer to %s", async (question, answer) => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.output_audio.delta", { start_ms: 5_000, end_ms: 8_000 });
    state.socket.emit("session.output_transcript.delta", { delta: question, start_ms: 5_000, end_ms: 8_000 });
    say(state, "answer", answer, 8_700);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state.generate).toHaveBeenCalledOnce();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    expect(state.turns).toContainEqual(expect.objectContaining({ speaker: "caller", text: answer }));
  });

  it("keeps an answer that starts while the question is still playing", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.output_transcript.delta", { delta: "Is this for heating or air conditioning?", start_ms: 5_000, end_ms: 8_000 });
    say(state, "barge", "Air conditioning.", 7_600);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state.generate).toHaveBeenCalledOnce();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it.each(["Hello?", "Okay.", "Are you still there?"])("finishes the lookup when the caller says %s", async (filler) => {
    const state = await setup();
    vi.useFakeTimers();
    let resume!: (value: { text: string; steps: [] }) => void;
    state.generate.mockReturnValueOnce(new Promise((resolve) => { resume = resolve; }));
    say(state, "lookup", "Do you have anything Tuesday morning?", 9_000);
    await vi.advanceTimersByTimeAsync(3_000);
    say(state, "filler", filler, 13_000, 13_300);
    await vi.advanceTimersByTimeAsync(1_000);
    resume({ text: "Tuesday at 9 is open.", steps: [] });
    await vi.advanceTimersByTimeAsync(100);
    expect(state.generate).toHaveBeenCalledOnce();
    expect(sent(state, "answer_")).toEqual([expect.objectContaining({ content: "Tuesday at 9 is open." })]);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("drops the old lookup when filler turns into a new request", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.generate.mockReturnValueOnce(new Promise(() => undefined));
    say(state, "lookup", "Do you have anything Tuesday?", 9_000);
    await vi.advanceTimersByTimeAsync(3_000);
    state.socket.emit("session.input_transcript.delta", { delta: "Okay", start_ms: 13_000, end_ms: 13_200 });
    say(state, "changed", " make it Friday instead.", 13_300);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state.generate).toHaveBeenCalledTimes(2);
    expect(sent(state, "answer_")).toEqual([expect.objectContaining({ delegation_id: "changed" })]);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("retries one failed AI request without the caller noticing", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.generate.mockRejectedValueOnce(Object.assign(new Error("private provider detail"), { code: "rate_limit_exceeded" }));
    say(state, "retry", "Can someone come today?", 9_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent(state, "answer_")).toEqual([expect.objectContaining({ content: "We're open until 5." })]);
    expect(state.onHangup).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("stays on the line and saves a callback once when the AI keeps failing", async () => {
    const onAgentUnavailable = vi.fn(async () => true);
    const state = await setup({ onAgentUnavailable });
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.generate.mockRejectedValue(new Error("down"));
    for (const index of [1, 2, 3]) {
      say(state, `failed_${index}`, `Request number ${index} please`, index * 10_000);
      await vi.advanceTimersByTimeAsync(3_000);
    }
    const answers = sent(state, "answer_").map((event) => event.content);
    expect(answers[0]).toContain("Offer to take a message");
    expect(answers[1]).toContain("asked the team to call them back");
    expect(answers[2]).toContain("asked the team to call them back");
    expect(onAgentUnavailable).toHaveBeenCalledOnce();
    expect(state.onHangup).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("promises no callback when one couldn't be saved", async () => {
    const state = await setup({ onAgentUnavailable: async () => false });
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.generate.mockRejectedValue(new Error("down"));
    say(state, "one", "Can you help me?", 10_000);
    await vi.advanceTimersByTimeAsync(3_000);
    say(state, "two", "Can you try again?", 20_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent(state, "answer_two")[0]!.content).toContain("Don't promise a callback");
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("speaks while a slow lookup runs and gives up on one that hangs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new Error("timeout")), ms);
      return controller.signal;
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state = createController();
    await state.start;
    state.generate.mockReturnValue(new Promise(() => undefined));
    say(state, "hung", "Can someone come today?", 9_000);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(sent(state, "progress_")).toHaveLength(1);
    expect(sent(state, "answer_")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent(state, "answer_")).toHaveLength(1);
    expect(state.onHangup).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    timeout.mockRestore();
  });

  it("does not repeat a booking when the AI fails after the tool ran", async () => {
    const state = await setup();
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    state.generate.mockImplementation((async (options: { onStepFinish: (step: unknown) => void }) => {
      options.onStepFinish({ toolCalls: [{ toolName: "bookAppointment" }], toolResults: [] });
      throw new Error("down");
    }) as never);
    say(state, "booking", "Yes, book it.", 9_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(state.generate).toHaveBeenCalledOnce();
    expect(sent(state, "answer_")[0]!.content).toContain("isn't certain it went through");
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it.each([
    ["Is it just the upstairs unit, or anything else?", false],
    ["Do you need just the repair?", false],
    ["Is there anything else I can help you with?", true],
    ["Anything else?", true],
    ["Your visit is booked for Tuesday.", true],
  ])("after %s, \"That's it\" ends the call: %s", async (question, ends) => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.output_transcript.delta", { delta: question, start_ms: 5_000, end_ms: 8_000 });
    state.socket.emit("session.input_transcript.delta", { delta: "That's it.", start_ms: 8_700, end_ms: 9_300 });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(state.onHangup).toHaveBeenCalledTimes(ends ? 1 : 0);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  const hears = (state: Awaited<ReturnType<typeof setup>>, speaker: "input" | "output", delta: string, at: number) =>
    state.socket.emit(`session.${speaker}_transcript.delta`, { delta, start_ms: at, end_ms: at + 500 });

  it("ends the call when its own goodbye is followed by quiet, however the caller said theirs", async () => {
    const state = await setup();
    vi.useFakeTimers();
    hears(state, "input", "Alrighty, catch you on the flip side.", 5_000);
    hears(state, "output", "Thanks for calling. Have a great day!", 6_000);
    await vi.advanceTimersByTimeAsync(3_000);
    hears(state, "input", "Okay.", 9_000);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(state.onHangup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(state.onHangup).toHaveBeenCalledExactlyOnceWith("caller_finished");
    expect(state.socket.sent).not.toContainEqual(expect.objectContaining({ event_id: "caller_farewell_live_1" }));
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it.each([
    ["the caller has one more thing", "Oh wait, how much is the visit?", "It is ninety-nine dollars."],
    ["the caller starts explaining", "The unit is on the roof", undefined],
  ])("stays on the line after its goodbye when %s", async (_case, caller, reply) => {
    const state = await setup();
    vi.useFakeTimers();
    hears(state, "input", "Thanks for the help.", 5_000);
    hears(state, "output", "You're welcome. Have a great day!", 6_000);
    await vi.advanceTimersByTimeAsync(3_000);
    hears(state, "input", caller, 9_000);
    if (reply) hears(state, "output", reply, 10_500);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(state.onHangup).not.toHaveBeenCalled();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("waits for work in progress before ending on its own goodbye", async () => {
    const state = await setup();
    vi.useFakeTimers();
    let finish!: (value: never) => void;
    state.generate.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    say(state, "note", "Put a note that the gate is gray.", 5_000);
    hears(state, "output", "Will do. Have a great day!", 6_000);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(state.onHangup).not.toHaveBeenCalled();
    finish({ text: "I added the note.", steps: [] } as never);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(state.onHangup).toHaveBeenCalledOnce();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it.each([
    ["Tchau tchau.", "Obrigado pela ligação. Tchau!"],
    ["Gracias, adiós.", "Gracias por llamar. ¡Adiós!"],
    ["Okay, bye bye.", "Of course. Take care!"],
  ])("answers %s in the same language when the model stays quiet", async (goodbye, line) => {
    const state = await setup();
    vi.useFakeTimers();
    hears(state, "input", goodbye, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.socket.sent).toContainEqual(expect.objectContaining({ event_id: "caller_farewell_live_1", content: line }));
    expect(state.onHangup).toHaveBeenCalledOnce();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });
});

describe("what the tools saved", () => {
  const booking = { kind: "booked" as const, startsAt: "2026-12-29T15:00:00.000Z" };
  const confirmation = "Your appointment is booked for Tuesday, December 29 at 10:00 AM.";
  const book = (actions: ActionLedger, work: Promise<unknown> = Promise.resolve()) => actions.run(work, () => booking);
  const ask = (state: Awaited<ReturnType<typeof setup>>, id: string, text: string, at: number) => {
    state.socket.emit("session.input_transcript.delta", { delta: text, start_ms: at, end_ms: at + 200 });
    state.socket.emit("session.delegation.created", { delegation: { id }, offset_ms: at + 100 });
  };

  it("confirms a committed booking when the model returns no text", async () => {
    const actions = new ActionLedger("America/New_York");
    const state = await setup({ actions });
    state.generate.mockImplementation((async () => { await book(actions); return { text: "", steps: [] }; }) as never);
    ask(state, "book", "Yes, book it.", 800);
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ delegation_id: "book", content: confirmation })));
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("still tells the caller when they talk over the save, and reminds the next turn", async () => {
    const actions = new ActionLedger("America/New_York");
    let commit!: () => void;
    const state = await setup({ actions });
    state.generate.mockImplementationOnce((async () => {
      await book(actions, new Promise<void>((resolve) => { commit = resolve; }));
      return { text: "Booked.", steps: [] };
    }) as never);
    ask(state, "book", "Yes, book it.", 800);
    await vi.waitFor(() => expect(state.generate).toHaveBeenCalledOnce());
    state.socket.emit("session.input_transcript.delta", { delta: "Actually, one more question.", start_ms: 4_000, end_ms: 5_000 });
    commit();
    await vi.waitFor(() => expect(state.socket.sent).toContainEqual(expect.objectContaining({ event_id: "action_book", content: confirmation })));
    state.socket.emit("session.delegation.created", { delegation: { id: "next" }, offset_ms: 5_100 });
    await vi.waitFor(() => expect(state.generate).toHaveBeenCalledTimes(2));
    expect(state.generate).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: expect.stringContaining(`Already saved in this call, confirmed by the system. Don't do these again:\n- ${confirmation}`) }));
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });
});

describe("a booking the voice model only claims", () => {
  const booking = { kind: "booked" as const, startsAt: "2026-12-29T15:00:00.000Z" };
  const claim = "Great, you're booked for Tuesday at 10.";
  /** Times were looked up, then the caller accepted one and the voice model never delegated. */
  async function acceptWithoutDelegating(options: Parameters<typeof setup>[0] = {}, tool = "findAvailability") {
    const actions = new ActionLedger("America/New_York");
    const state = await setup({ actions, toolNames: [tool], ...options });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "What times do you have?", start_ms: 800, end_ms: 1_000 });
    state.socket.emit("session.delegation.created", { delegation: { id: "times" }, offset_ms: 900 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.generate).toHaveBeenCalledOnce();
    state.socket.emit("session.input_transcript.delta", { delta: "Ten works for me.", start_ms: 9_000, end_ms: 9_500 });
    return { ...state, actions };
  }
  const says = (state: { socket: { emit: (type: string, event: unknown) => unknown } }, delta: string, at: number) =>
    state.socket.emit("session.output_transcript.delta", { delta, start_ms: at, end_ms: at + 500 });

  it("books it for real and tells the caller, once", async () => {
    const state = await acceptWithoutDelegating();
    state.generate.mockImplementation((async () => { await state.actions.run(Promise.resolve(), () => booking); return { text: "You're booked for Tuesday at 10 AM.", steps: [] }; }) as never);
    says(state, claim, 10_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.generate).toHaveBeenCalledTimes(2);
    expect(state.generate).toHaveBeenLastCalledWith(expect.objectContaining({ prompt: expect.stringContaining("nothing is saved") }));
    expect(state.socket.sent).toContainEqual(expect.objectContaining({ event_id: "booking_rescue_1", content: "You're booked for Tuesday at 10 AM." }));
    says(state, " You're booked for Tuesday at 10 AM.", 12_500);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(state.generate).toHaveBeenCalledTimes(2);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });

  it("alerts the team when the caller leaves before it is fixed", async () => {
    const onUnsavedBooking = vi.fn();
    const state = await acceptWithoutDelegating({ onUnsavedBooking });
    state.generate.mockImplementation((() => new Promise(() => undefined)) as never);
    says(state, claim, 10_000);
    await vi.advanceTimersByTimeAsync(1_000);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    await vi.advanceTimersByTimeAsync(10);
    expect(onUnsavedBooking).toHaveBeenCalledOnce();
  });

  it("leaves a confirmed existing appointment and an ordinary offer alone", async () => {
    const lookup = await acceptWithoutDelegating({}, "lookupAppointmentForChange");
    says(lookup, "Your appointment is confirmed for Tuesday.", 10_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lookup.generate).toHaveBeenCalledOnce();
    lookup.socket.emit("session.closed", { reason: "remote_hangup" });
    vi.useRealTimers();
    const offer = await acceptWithoutDelegating();
    says(offer, "What address should I use for the visit?", 10_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(offer.generate).toHaveBeenCalledOnce();
    offer.socket.emit("session.closed", { reason: "remote_hangup" });
  });
});

describe("emergencies", () => {
  it("speaks the fixed safety wording once, before the AI answers", async () => {
    const onEmergency = vi.fn();
    const state = await setup({ onEmergency });
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "I smell gas in my kitchen.", start_ms: 900, end_ms: 1_800 });
    expect(state.socket.sent.at(-1)).toMatchObject({ type: "session.commentary.append", content: expect.stringContaining("call 911") });
    expect(onEmergency).toHaveBeenCalledExactlyOnceWith({ kind: "gas", callerText: "I smell gas in my kitchen." });
    let waited = false;
    void state.controller.waitForSafetyNotice().then(() => { waited = true; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(waited).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(waited).toBe(true);
    state.socket.emit("session.input_transcript.delta", { delta: "The gas smell is strong.", start_ms: 12_000, end_ms: 13_000 });
    expect(onEmergency).toHaveBeenCalledOnce();
    state.socket.emit("session.closed", { reason: "remote_hangup" });
  });
});

describe("transcript turns the caller adds to late", () => {
  it("reports a turn again, under the same number, once the added words settle", async () => {
    const state = await setup();
    vi.useFakeTimers();
    state.socket.emit("session.input_transcript.delta", { delta: "My address is 12 Oak Street", start_ms: 5_000, end_ms: 7_000 });
    state.socket.emit("session.output_transcript.delta", { delta: "Mm-hm.", start_ms: 6_800, end_ms: 7_100 });
    expect(state.turns).toEqual([{ sequence: 1, speaker: "caller", text: "My address is 12 Oak Street" }]);
    state.socket.emit("session.input_transcript.delta", { delta: " apartment 4,", start_ms: 7_050, end_ms: 8_000 });
    state.socket.emit("session.input_transcript.delta", { delta: " and my number is 415 555 0100.", start_ms: 8_000, end_ms: 9_500 });
    expect(state.turns).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(state.turns.slice(1)).toEqual([{ sequence: 1, speaker: "caller", text: "My address is 12 Oak Street apartment 4, and my number is 415 555 0100." }]);
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    expect(state.turns.slice(2)).toEqual([{ sequence: 2, speaker: "assistant", text: "Mm-hm." }]);
  });

  it("reports added words that were still settling when the call ended", async () => {
    const state = await setup();
    state.socket.emit("session.input_transcript.delta", { delta: "My number is 415 555", start_ms: 5_000, end_ms: 7_000 });
    state.socket.emit("session.output_transcript.delta", { delta: "Okay,", start_ms: 7_300, end_ms: 7_600 });
    state.socket.emit("session.input_transcript.delta", { delta: " 0100.", start_ms: 7_000, end_ms: 7_250 });
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    expect(state.turns.filter((turn) => turn.sequence === 1).at(-1)).toEqual({ sequence: 1, speaker: "caller", text: "My number is 415 555 0100." });
  });
});

describe("a caller who hangs up during the greeting", () => {
  it.each([
    ["remote_hangup", "caller_hung_up"],
    ["connection_lost", "greeting_start_failed"],
  ])("reports %s as %s", async (reason, expected) => {
    behavior.autoAudio = false;
    const state = await setup();
    const failure = expect(state.start).rejects.toMatchObject({ reason: expected });
    state.socket.emit("session.closed", { reason });
    state.socket.emit("close");
    await failure;
    expect(state.closed).toHaveLength(0);
  });

  it("doesn't start a call that closed in the same instant as its first audio", async () => {
    behavior.autoAudio = false;
    const state = await setup();
    const failure = expect(state.start).rejects.toMatchObject({ reason: "caller_hung_up" });
    state.socket.emit("session.commentary.appended", { client_event_id: "kyra_initial_greeting" });
    state.socket.emit("session.output_audio.delta", { delta: "audio" });
    state.socket.emit("session.closed", { reason: "remote_hangup" });
    await failure;
  });
});

describe("closing for a shutdown", () => {
  it("hands back a call that is still starting instead of ending it", async () => {
    behavior.autoAudio = false;
    const state = await setup();
    const failure = expect(state.start).rejects.toMatchObject({ errorCode: "worker_shutting_down" });
    await state.controller.close();
    await failure;
    expect(state.onHangup).not.toHaveBeenCalled();
    expect(state.closed).toHaveLength(0);
  });

  it("ends a running call and reports the lost connection", async () => {
    const state = await setup({ channel: "voice" });
    await state.controller.close();
    expect(state.onHangup).toHaveBeenCalledExactlyOnceWith("connection_lost");
    expect(state.closed).toEqual([expect.objectContaining({ closeReason: "sideband_closed", sessionConfirmedClosed: false })]);
  });
});
