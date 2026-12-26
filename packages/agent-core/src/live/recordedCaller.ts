import type OpenAI from "openai";
import { LiveWS } from "openai/resources/live/ws";
import type { SessionConfig } from "openai/resources/live/live";

import { EVALUATION_CLIPS, type EvaluationClipId, type EvaluationScenario } from "@lobbystack/shared";

import type { NextLinePicker } from "../nextLine";

/** Phone-quality audio, both ways: one byte of G.711 μ-law is an eighth of a millisecond. */
const BYTES_PER_MS = 8;
const SILENCE = 0xff;
const SEND_EVERY_MS = 100;
const START_TIMEOUT_MS = 15_000;
/** How long the receptionist must be quiet before the caller takes their turn. */
const TURN_GAP_MS = 1_300;
/** The longest gap inside one sentence. */
const BREATH_MS = 300;
/** Asks again what to say when nothing at all has happened for this long. */
const NUDGE_MS = 12_000;
/** Looks again this soon after choosing to wait, in case the receptionist was already done. */
const RECONSIDER_MS = 5_000;
/** Time for the session to confirm it closed, so the receptionist's side records a normal ending. */
const CLOSE_MS = 3_000;
/** How far into the receptionist's reply an interruption starts. */
const INTERRUPT_AFTER_MS = 1_200;
/** Time for the receptionist to say goodbye back before the caller hangs up. */
const GOODBYE_MS = 6_000;
const MAX_LINES = 30;

/** Lines after which the caller hangs up, unless the test is whether the receptionist does. */
const GOODBYES: ReadonlySet<EvaluationClipId> = new Set<EvaluationClipId>(["goodbye", "goodbye_es", "leaving", "leaving_pt", "give_up"]);

/** μ-law keeps loudness in the low seven bits, inverted: 0x7f is silence and 0 is the loudest. */
function isAudible(audio: Buffer): boolean {
  return audio.some((byte) => (byte & 0x7f) < 0x50);
}

/** A refused key shows up only in the text of the socket's error ("Unexpected server response: 401"). */
function isRefusedKey(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) if (/\b40[13]\b/.test(current.message)) return true;
  return false;
}

export type RecordedCallTurn = { speaker: "caller" | "receptionist"; text: string; at: number };
export type RecordedCallEnd = "receptionist_or_network" | "caller_hung_up" | "time_limit" | "caller_failed";
export type RecordedCallResult = { durationSeconds: number; endedBecause: RecordedCallEnd; transcript: RecordedCallTurn[] };

/** The part of the OpenAI socket this uses, so tests can stand in for it. */
export type PrimarySocket = {
  on(type: string, listener: (event: never) => void): unknown;
  send(event: Record<string, unknown>): void;
  close(): void;
};

export function openPrimarySocket(client: OpenAI): PrimarySocket {
  return new LiveWS(client) as unknown as PrimarySocket;
}

/**
 * A simulated customer made of recordings. It opens a GPT-Live session the way
 * a browser caller would, plays recorded lines into it in real time, and picks
 * the next line from the scenario's list. Nothing is synthesised while it runs.
 */
export class RecordedCaller {
  readonly finished: Promise<RecordedCallResult>;
  private finish!: (result: RecordedCallResult) => void;
  private timer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;
  private sentBytes = 0;
  private playing: Buffer | undefined;
  private ended = false;
  private readonly transcript: RecordedCallTurn[] = [];
  /** When the audio received so far will have finished playing, as a person would hear it. */
  private playedUntil = 0;
  /** The end of the last audible part of it. */
  private receptionistUntil = 0;
  private receptionistSince = 0;
  private lineEndedAt = 0;
  private lastLine: EvaluationClipId | undefined;
  private lines = 0;
  private interrupted = false;
  private wentQuiet = false;
  private decidedAt = 0;
  private picking = false;
  private waited = false;
  private pickFailures = 0;

  constructor(private readonly options: {
    socket: PrimarySocket;
    session: SessionConfig;
    scenario: EvaluationScenario;
    clips: ReadonlyMap<EvaluationClipId, Buffer>;
    pick: NextLinePicker;
    maxSeconds: number;
    now?: () => number;
  }) {
    this.finished = new Promise((resolve) => { this.finish = resolve; });
  }

  private now(): number { return (this.options.now ?? Date.now)(); }

  /** Opens the session and starts sending audio. Resolves with the session id the receptionist attaches to. */
  async start(): Promise<string> {
    const { socket, session } = this.options;
    try {
      return await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(() => reject(Object.assign(new Error("The voice session didn't start."), { code: "session_timeout" })), START_TIMEOUT_MS);
        const settle = (run: () => void) => { clearTimeout(timeout); run(); };
        socket.on("session.started", (event: { session: { id: string } }) => settle(() => {
          this.startedAt = this.now();
          this.lineEndedAt = this.startedAt;
          this.timer = setInterval(() => this.tick(), SEND_EVERY_MS);
          resolve(event.session.id);
        }));
        socket.on("session.output_audio.delta", (event: { delta: string }) => this.hearAudio(event.delta));
        socket.on("session.output_transcript.delta", (event: { delta: string }) => this.hearText(event.delta));
        socket.on("session.closed", () => this.end("receptionist_or_network"));
        socket.on("close", () => { settle(() => reject(Object.assign(new Error("The voice session closed."), { code: "session_refused" }))); this.end("receptionist_or_network"); });
        socket.on("error", (error: Error) => settle(() => reject(Object.assign(new Error("The voice session failed.", { cause: error }), { code: isRefusedKey(error) ? "provider_refused" : "session_refused" }))));
        socket.send({
          type: "session.start",
          session: { ...session, audio: { ...session.audio, format: { type: "audio/pcmu", rate: 8_000 } } },
        });
      });
    } catch (error) {
      this.end("caller_failed");
      throw error;
    }
  }

  hangUp(reason: RecordedCallEnd = "caller_hung_up"): void { this.end(reason); }

  private end(endedBecause: RecordedCallEnd): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer);
    if (endedBecause !== "receptionist_or_network") try { this.options.socket.send({ type: "session.close" }); } catch { /* Already gone. */ }
    const close = () => { try { this.options.socket.close(); } catch { /* Already gone. */ } };
    if (this.startedAt && endedBecause !== "receptionist_or_network") {
      const timer = setTimeout(close, CLOSE_MS);
      this.options.socket.on("session.closed", () => { clearTimeout(timer); close(); });
    } else close();
    this.finish({ durationSeconds: this.startedAt ? Math.round((this.now() - this.startedAt) / 1000) : 0, endedBecause, transcript: this.transcript.map((turn) => ({ ...turn, text: turn.text.trim() })).filter((turn) => turn.text) });
  }

  private hearAudio(delta: string): void {
    const now = this.now();
    const audio = Buffer.from(delta, "base64");
    this.playedUntil = Math.max(now, this.playedUntil) + audio.length / BYTES_PER_MS;
    // The session may stream silence between replies, which isn't speech.
    if (!isAudible(audio)) return;
    // A gap in speech this long starts a new reply; shorter ones are breaths.
    if (now > this.receptionistUntil + TURN_GAP_MS) this.receptionistSince = now;
    this.receptionistUntil = this.playedUntil;
  }

  private hearText(delta: string): void {
    const last = this.transcript.at(-1);
    if (last?.speaker === "receptionist") last.text += delta;
    else this.transcript.push({ speaker: "receptionist", text: delta, at: this.seconds() });
  }

  private seconds(): number { return Math.round((this.now() - this.startedAt) / 1000); }

  private play(id: EvaluationClipId): void {
    const audio = this.options.clips.get(id);
    if (!audio) return this.end("caller_failed");
    this.playing = audio;
    this.lastLine = id;
    this.lines += 1;
    this.lineEndedAt = this.now() + audio.length / BYTES_PER_MS;
    this.decidedAt = this.lineEndedAt;
    this.transcript.push({ speaker: "caller", text: EVALUATION_CLIPS[id], at: this.seconds() });
    if (this.options.scenario.silentAfter === id) this.wentQuiet = true;
  }

  private tick(): void {
    if (this.ended) return;
    const now = this.now();
    if (now - this.startedAt >= this.options.maxSeconds * 1000) return this.end("time_limit");
    this.sendAudio(now);
    this.takeTurn(now);
  }

  /** Real time by the clock, so a late timer doesn't leave gaps in the audio. */
  private sendAudio(now: number): void {
    const size = Math.round((now - this.startedAt) * BYTES_PER_MS) - this.sentBytes;
    if (size <= 0) return;
    const chunk = Buffer.alloc(size, SILENCE);
    if (this.playing) {
      const part = this.playing.subarray(0, size);
      part.copy(chunk);
      this.playing = part.length < this.playing.length ? this.playing.subarray(part.length) : undefined;
    }
    this.sentBytes += size;
    this.options.socket.send({ type: "session.input_audio.append", audio: chunk.toString("base64") });
  }

  private takeTurn(now: number): void {
    const { scenario } = this.options;
    if (this.playing || now < this.lineEndedAt || this.wentQuiet || !scenario.opening) return;
    // Audio arrives in pieces, so a moment without any is still the same sentence.
    const speaking = now < this.receptionistUntil + BREATH_MS;
    const { interruption } = scenario;
    if (interruption && !this.interrupted && this.lastLine === interruption.after && speaking
      && this.receptionistUntil > this.lineEndedAt && now - Math.max(this.receptionistSince, this.lineEndedAt) >= INTERRUPT_AFTER_MS) {
      this.interrupted = true;
      return this.play(interruption.clip);
    }
    if (this.lastLine && GOODBYES.has(this.lastLine)) {
      const answered = this.receptionistUntil > this.lineEndedAt && now > this.receptionistUntil + TURN_GAP_MS;
      if (answered || now > this.lineEndedAt + GOODBYE_MS && !speaking) this.end("caller_hung_up");
      return;
    }
    if (speaking || now < this.receptionistUntil + TURN_GAP_MS) return;
    // Someone who hears nothing at all still says why they called.
    if (!this.lastLine) {
      if (this.receptionistUntil || now - this.startedAt > NUDGE_MS) this.play(scenario.opening);
      return;
    }
    const heardMore = this.receptionistUntil > this.decidedAt;
    if (this.picking || !heardMore && now < this.decidedAt + (this.waited ? RECONSIDER_MS : NUDGE_MS)) return;
    if (this.lines >= MAX_LINES) return this.end("caller_failed");
    void this.pickLine(now);
  }

  private async pickLine(now: number): Promise<void> {
    this.picking = true;
    this.decidedAt = now;
    this.waited = false;
    const heardUntil = this.receptionistUntil;
    try {
      const line = await this.options.pick({
        caller: this.options.scenario.caller,
        lines: this.options.scenario.clips,
        transcript: this.transcript.map(({ speaker, text }) => ({ speaker, text })),
        silentSeconds: Math.round((now - Math.max(this.receptionistUntil, this.lineEndedAt)) / 1000),
      });
      this.pickFailures = 0;
      // The receptionist went on talking meanwhile, so listen to that first.
      if (this.ended || this.receptionistUntil !== heardUntil) return;
      if (line) this.play(line);
      else this.waited = true;
    } catch {
      this.pickFailures += 1;
      if (this.pickFailures >= 3) this.end("caller_failed");
      else this.decidedAt = this.now() - NUDGE_MS + 1_000;
    } finally {
      this.picking = false;
    }
  }
}
