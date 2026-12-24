import type { AddressInfo } from "node:net";

import OpenAI from "openai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";

import { LiveCallController, type LiveCallSummary, type LiveCallTurn } from "./callController";

/** Uses the real SDK against a local server, because reconnecting is the SDK's behaviour. */
describe("a network blip on the sideband", () => {
  let server: WebSocketServer;
  let sockets: Array<{ socket: WebSocket; path: string; received: Array<{ type: string; event_id?: string }> }>;
  let accepting: boolean;

  beforeEach(async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    sockets = [];
    accepting = true;
    server = new WebSocketServer({ port: 0, host: "127.0.0.1", verifyClient: () => accepting });
    server.on("connection", (socket, request) => {
      const entry = { socket, path: request.url ?? "", received: [] as Array<{ type: string; event_id?: string }> };
      sockets.push(entry);
      socket.on("message", (data) => {
        const event = JSON.parse(String(data)) as { type: string; event_id?: string };
        entry.received.push(event);
        if (event.event_id !== "kyra_initial_greeting") return;
        send(socket, { type: "session.commentary.appended", client_event_id: event.event_id });
        send(socket, { type: "session.output_audio.delta", delta: "audio" });
      });
    });
    await new Promise<void>((resolve) => server.once("listening", resolve));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const { socket } of sockets) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const send = (socket: WebSocket, event: Record<string, unknown>) => socket.send(JSON.stringify(event));

  async function startCall() {
    const turns: LiveCallTurn[] = [];
    const closed: LiveCallSummary[] = [];
    const onHangup = vi.fn();
    const generate = vi.fn(async () => ({ text: "We're open until 5.", steps: [] }));
    const controller = new LiveCallController({
      client: new OpenAI({ apiKey: "test", baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }),
      sessionId: "live_1", channel: "voice", agent: { generate } as never, greeting: "Thanks for calling Northside Plumbing.",
      onTurn: (turn) => turns.push(turn), onClose: (summary) => closed.push(summary), onHangup,
    });
    await controller.start();
    return { controller, turns, closed, onHangup, generate };
  }

  it("reattaches to the same session and keeps the call, without doubling replayed words", async () => {
    const call = await startCall();
    const spoken = { type: "session.output_transcript.delta", event_id: "event_1", delta: "How can I help?", start_ms: 1_000, end_ms: 2_000 };
    const asked = { type: "session.input_transcript.delta", event_id: "event_2", delta: "Are you open today?", start_ms: 5_000, end_ms: 6_000 };
    send(sockets[0]!.socket, spoken);
    send(sockets[0]!.socket, asked);
    await vi.waitFor(() => expect(call.turns).toHaveLength(1));
    sockets[0]!.socket.terminate();
    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 3_000 });
    expect(sockets[1]!.path).toBe(sockets[0]!.path);
    expect(sockets[1]!.path).toContain("live_1");

    for (const event of [spoken, asked, { type: "session.delegation.created", event_id: "event_3", delegation: { id: "hours" }, offset_ms: 6_200 }]) send(sockets[1]!.socket, event);
    await vi.waitFor(() => expect(sockets[1]!.received).toContainEqual(expect.objectContaining({ event_id: "answer_hours" })), { timeout: 3_000 });
    expect(sockets[1]!.received).not.toContainEqual(expect.objectContaining({ event_id: "kyra_initial_greeting" }));
    expect(call.generate).toHaveBeenCalledOnce();
    expect(call.onHangup).not.toHaveBeenCalled();

    send(sockets[1]!.socket, { type: "session.closed", event_id: "event_4", reason: "remote_hangup", usage: { seconds: 12 } });
    await vi.waitFor(() => expect(call.closed).toEqual([expect.objectContaining({ closeReason: "remote_hangup", billedSeconds: 12 })]));
    expect(call.turns).toEqual([
      { sequence: 1, speaker: "assistant", text: "How can I help?" },
      { sequence: 2, speaker: "caller", text: "Are you open today?" },
    ]);
  });

  it("ends the call within seconds when it can't get back", async () => {
    const call = await startCall();
    accepting = false;
    sockets[0]!.socket.terminate();
    await vi.waitFor(() => expect(call.closed).toHaveLength(1), { timeout: 5_000 });
    expect(call.onHangup).toHaveBeenCalledExactlyOnceWith("connection_lost");
    expect(call.closed[0]).toMatchObject({ closeReason: "sideband_closed", sessionConfirmedClosed: false });
  });

  it("doesn't reattach to a call that is already ending", async () => {
    const call = await startCall();
    call.controller.endCallNow("duration_limit");
    sockets[0]!.socket.terminate();
    await vi.waitFor(() => expect(call.closed).toHaveLength(1), { timeout: 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(sockets).toHaveLength(1);
  });
});
