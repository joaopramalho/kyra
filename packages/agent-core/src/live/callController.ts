import type OpenAI from "openai";
import type { DelegationCreatedEvent } from "openai/resources/live/live";
import { SidebandWS } from "openai/resources/live/sideband/ws";

import { detectEmergency, guessLanguage, looksPortuguese, voiceSafetyNotice, type EmergencyKind } from "@lobbystack/shared";

import type { ReceptionistAgent } from "../agent";
import type { CallTransferOutcome } from "../tools";
import { claimsBooking } from "./bookingClaim";
import { closingLine, isCallerClosing, isClosingTalk, soundsLikeGoodbye } from "./callerGoodbye";
import { isEchoOf, isFillerSpeech } from "./callerSpeech";
import { LiveLatencyTracker, type LiveCallLatency } from "./latency";
import { describeActions, type ActionLedger } from "../actions";
import { classifyHumanTransfer, mayBeHumanTransfer, normalizeVoiceText } from "./transferIntent";

type Turn = { role: "caller" | "receptionist"; text: string; startMs: number; endMs: number; discarded?: boolean; emittedText?: string };
type CallerInput = Turn & { consumed: boolean; consumedAtOffsetMs?: number; transferHandled?: boolean; delegationId?: string; filler?: boolean };
type TranscriptWaiter = {
  offsetMs: number;
  delegationId: string;
  startedAt: number;
  resolve: (input: CallerInput | null) => void;
  deadlineTimer: ReturnType<typeof setTimeout>;
  quietTimer?: ReturnType<typeof setTimeout>;
  candidate?: CallerInput;
};

export type DelegationTiming = {
  delegationId: string;
  offsetMs: number;
  transcriptWaitMs: number;
  agentMs: number;
  totalMs: number;
  tools: string[];
  answer: string;
  failed: boolean;
};

export type LiveCallSummary = {
  sessionId: string;
  callId?: string;
  hangupState: LiveCallHangupState;
  hangupSource?: LiveCallEndSource;
  providerHangupOutcome: "not_requested" | "accepted" | "failed" | "unconfirmed";
  sessionConfirmedClosed: boolean;
  providerCallDisconnected: boolean;
  durationMs: number;
  /** Session length OpenAI bills for, when the session closed normally. */
  billedSeconds?: number;
  delegations: DelegationTiming[];
  closeReason?: string;
  /** What the caller heard: when the receptionist first spoke and the gap before each answer. */
  latency?: LiveCallLatency;
};

/**
 * A finished stretch of speech by one side, numbered in call order. A sequence is
 * reported again with the full text when late words extend it, so the last report wins.
 */
export type LiveCallTurn = { sequence: number; speaker: "caller" | "assistant"; text: string };

export type LiveCallTimeout = "silence_timeout" | "duration_limit";
export type LiveCallEndReason = "caller_finished" | "spam" | "abuse" | LiveCallTimeout | "caller_hung_up" | "connection_lost";
export type LiveCallEndSource = "caller_intent" | "model_tool" | "timeout" | "provider" | "error";
export type LiveCallHangupState = "active" | "closing_requested" | "farewell_in_progress" | "hangup_requested" | "closed" | "hangup_failed";

export type LiveCallControllerOptions = {
  client: OpenAI;
  sessionId: string;
  callId?: string;
  channel?: "voice" | "web_voice";
  agent: ReceptionistAgent;
  /** Spoken as soon as the call connects, so the caller doesn't have to speak first. */
  greeting?: string;
  /** Hang up after this long without caller activity or an authorized output burst. */
  silenceTimeoutMs?: number;
  /** Hang up when the call runs this long. */
  maxDurationMs?: number;
  /** Audio is flowing: the session started. */
  onStarted?: () => void;
  onTurn?: (turn: LiveCallTurn) => void;
  onTimeout?: (reason: LiveCallTimeout) => void;
  onEndIntent?: (reason: LiveCallEndReason, source: LiveCallEndSource) => void;
  onHangup?: (reason: LiveCallEndReason) => Promise<void> | void;
  onDelegation?: (timing: DelegationTiming) => void;
  onHumanTransfer?: () => Promise<CallTransferOutcome>;
  providerMayHaveTransfer?: () => boolean;
  /** The caller described a danger. The safety wording has already been sent to be spoken. */
  onEmergency?: (event: { kind: EmergencyKind; callerText: string }) => void;
  /** The text agent keeps failing. Resolves true once a callback request is saved for the team. */
  onAgentUnavailable?: () => Promise<boolean>;
  /** The call ended with the caller believing in an appointment that was never saved. */
  onUnsavedBooking?: () => void;
  /** The same ledger the agent's tools write to. */
  actions?: ActionLedger;
  onClose?: (summary: LiveCallSummary) => void;
};

// Commentary appends are capped at 500 tokens; a spoken answer is far shorter.
const MAX_ANSWER_CHARS = 1_200;
// The caller's last words can arrive just after the delegation event.
const TRANSCRIPT_WAIT_MS = 300;
const TRANSCRIPT_QUIET_MS = 80;
const ECHO_TRANSCRIPT_QUIET_MS = 400;
const ECHO_WINDOW_MS = 1_500;
const CALLER_FRAGMENT_GAP_MS = 1_500;
// Transcript events describe the media interval; delegation events describe
// when work was handed off. Allow small timeline skew while keeping the input
// tied to speech immediately preceding the delegation.
const DELEGATION_INPUT_SKEW_MS = 1_500;
const MAX_CALLER_INPUT_AGE_MS = 10_000;
const SIDEBAND_OPEN_TIMEOUT_MS = 4_000;
// A network blip closes only our side channel; the caller is still talking to
// GPT-Live. Reattach quickly, or end the call before the silence gets long.
const SIDEBAND_RECONNECT = { maxRetries: 3, initialDelay: 250, maxDelay: 1_000 };
const SIDEBAND_RECONNECT_BUDGET_MS = 5_000;
const GREETING_AUDIO_TIMEOUT_MS = 4_000;
const GREETING_EVENT_ID = "kyra_initial_greeting";
// A browser connects its audio only after it gets our answer. OpenAI doesn't say
// whether it keeps a greeting sent before that, so send it again if none is confirmed.
const BROWSER_GREETING_RETRY_MS = 3_000;
const BROWSER_GREETING_ATTEMPTS = 3;
// GPT-Live exposes ordered audio deltas, not a response-complete event. This
// bounded drain heuristic is not proof that a human heard every audio sample.
const FINAL_AUDIO_IDLE_MS = 500;
const FINAL_AUDIO_START_GRACE_MS = 1_200;
const FINAL_AUDIO_MAX_DRAIN_MS = 4_500;
const FINAL_QUESTION_TIMEOUT_MS = 12_000;
// Once the receptionist has said goodbye, this much quiet means the call is over.
const GOODBYE_SILENCE_MS = 5_000;
// The SDK has no final input-transcript event. Keep the full fragment window
// unless transcript punctuation indicates the caller has completed the thought.
const CALLER_INTENT_TERMINAL_QUIET_MS = 600;
const AUDIO_BURST_GAP_MS = 1_200;
// Late words arrive in fragments, so save the corrected turn once they settle.
const TURN_UPDATE_QUIET_MS = 500;
/** A pause this long after "you're booked" means the sentence is over. */
const BOOKING_CLAIM_QUIET_MS = 400;
const MAX_BOOKING_RESCUES = 3;
const OUTPUT_EVIDENCE_GRACE_MS = 1_500;
const FICTIONAL_SPEAKER = /(?:^|[\r\n]|[.!?]\s+)\s*(?:caller|assistant|receptionist|cliente|assistente)\s*:/i;
const NON_SPEECH_TRANSCRIPT = /^\s*(?:\[|\()(?:noise|silence|inaudible|unintelligible|music|background noise|blank audio|ruído|silêncio|música)(?:\]|\))\s*$/i;
const ENDING_WITH_FAREWELL = new Set<LiveCallEndReason>(["caller_finished", "silence_timeout"]);
const HANGUP_CONFIRMATION_TIMEOUT_MS = 5_000;
const HANGUP_RECOVERY_TIMEOUT_MS = 2_000;
// The text agent may run several tools, so tell the caller we're still working
// before giving up on it.
const AGENT_PROGRESS_MS = 8_000;
const AGENT_TIMEOUT_MS = 25_000;
const AGENT_RETRY_DELAY_MS = 300;
const AGENT_FAILURES_BEFORE_CALLBACK = 2;
// Leaves time to hear the safety wording before a transfer moves the call away.
const SAFETY_NOTICE_MS = 9_000;
const PROGRESS_NOTICE = { en: "Still checking that for you, one more moment.", es: "Sigo revisando eso, un momento más por favor." };
const UNCONFIRMED_ACTION_ANSWER = "Say the system didn't confirm that last step, so it isn't certain it went through. Don't say it succeeded or failed. Offer to have the team call back to confirm it.";
const CALLBACK_SAVED_ANSWER = "Apologize that you're having technical trouble, and say you've asked the team to call them back.";
const CALLBACK_UNSAVED_ANSWER = "Apologize that you're having technical trouble and can't complete that right now. Ask them to please call back a little later. Don't promise a callback.";
const FALLBACK_ANSWER = "Sorry, I couldn't check that just now. Offer to take a message so the team can follow up.";

// A successful tool result is the authority for a committed appointment change,
// not the text model's interpretation of that result. Keep this guard at the
// final voice boundary so even an incorrect model reply cannot tell the caller
// that a committed change failed.
function committedAppointmentChange(steps: readonly { toolResults?: readonly { toolName: string; output: unknown }[] }[]) {
  const completed = steps.flatMap((step) => step.toolResults ?? []).filter((result) => (
    (result.toolName === "rescheduleAppointment" || result.toolName === "cancelAppointment")
    && typeof result.output === "object"
    && result.output !== null
    && "ok" in result.output
    && result.output.ok === true
  )).at(-1);
  if (!completed) return undefined;
  return completed.toolName === "rescheduleAppointment"
    ? { operation: "reschedule_appointment", confirmation: "Your appointment has been successfully rescheduled. Is there anything else I can help you with?" }
    : { operation: "cancel_appointment", confirmation: "Your appointment has been successfully canceled. Is there anything else I can help you with?" };
}
type AgentResult = Awaited<ReturnType<ReceptionistAgent["generate"]>>;

/** Tools that change something, so an interrupted run may have taken effect. */
const ACTION_TOOLS = new Set(["bookAppointment", "requestAppointment", "takeMessage", "rescheduleAppointment", "cancelAppointment", "transferCall"]);

class AgentStoppedAfterTools extends Error {
  constructor(readonly steps: AgentResult["steps"], cause: unknown) {
    super("agent_stopped_after_tools", { cause });
  }
}

/** The SDK normally honours the signal; this guarantees the wait ends if a provider doesn't. */
function rejectOnAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

type SidebandAudioEvents = {
  on(type: string, listener: (event: { start_ms?: number; end_ms?: number }) => void): unknown;
  off(type: string, listener: (event: { start_ms?: number; end_ms?: number }) => void): unknown;
};

type GreetingAckEvents = {
  on(event: "session.commentary.appended", listener: (event: { client_event_id?: string }) => void): void;
  off(event: "session.commentary.appended", listener: (event: { client_event_id?: string }) => void): void;
};

/** `caller_hung_up` is an ordinary early hangup, not a fault of ours or the provider's. */
export type LiveCallStartupFailureReason = "sideband_connection_failed" | "greeting_start_failed" | "caller_hung_up";

export class LiveCallStartupError extends Error {
  constructor(readonly reason: LiveCallStartupFailureReason, readonly errorCode?: string) {
    super(reason);
    this.name = "LiveCallStartupError";
  }
}

function safeProviderCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  const nested = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : undefined;
  const deeper = nested?.error && typeof nested.error === "object" ? nested.error as Record<string, unknown> : undefined;
  const code = record.code ?? nested?.code ?? deeper?.code;
  return typeof code === "string" && /^[a-z0-9_.-]{1,80}$/i.test(code) ? code : undefined;
}

/**
 * Holds the sideband connection for one GPT-Live session for the whole call and
 * answers every delegation with the receptionist agent.
 */
export class LiveCallController {
  private readonly startedAt = Date.now();
  private readonly turns: Turn[] = [];
  private readonly delegations: DelegationTiming[] = [];
  private readonly seenDelegations = new Set<string>();
  private latestDelegationOffsetMs = -1;
  private readonly abort = new AbortController();
  private pendingAgentTurn: AbortController | undefined;
  private startup: Promise<void> | undefined;
  private socket: SidebandWS | undefined;
  private transcriptWaiters: TranscriptWaiter[] = [];
  private readonly callerInputs: CallerInput[] = [];
  private readonly callerTranscriptIds = new Set<string>();
  private readonly callerTranscriptRanges = new Map<string, string>();
  private readonly outputTranscriptIds = new Set<string>();
  private readonly outputTranscriptRanges = new Map<string, string>();
  private sidebandLostAt = 0;
  private latestMediaOffsetMs = 0;
  private lastOutputEndMs: number | undefined;
  private lastAuthorizedOutputInput: CallerInput | undefined;
  private commentaryForOutput = false;
  private speechCorrectionSent = false;
  private repeatedGreetingLogged = false;
  private readonly outputEvidenceTimers = new Set<ReturnType<typeof setTimeout>>();
  private emittedTurns = 0;
  private turnUpdateTimer: ReturnType<typeof setTimeout> | undefined;
  private transferLanguage: ReturnType<typeof classifyHumanTransfer>;
  private silenceTimer: ReturnType<typeof setTimeout> | undefined;
  private durationTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly latency = new LiveLatencyTracker();
  private ready = false;
  private greetingSent = false;
  private greetingRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private mediaStartedNotified = false;
  private startupFailure: LiveCallStartupError | undefined;
  private startupFailureReject: ((error: LiveCallStartupError) => void) | undefined;
  private pendingEndReason: LiveCallEndReason | undefined;
  private finalAudioIdleTimer: ReturnType<typeof setTimeout> | undefined;
  private finalAudioMaxTimer: ReturnType<typeof setTimeout> | undefined;
  private finalQuestionAudioIdleTimer: ReturnType<typeof setTimeout> | undefined;
  private finalQuestionTimer: ReturnType<typeof setTimeout> | undefined;
  private callerIntentTimer: ReturnType<typeof setTimeout> | undefined;
  private callerFarewellFallbackTimer: ReturnType<typeof setTimeout> | undefined;
  private bookingClaimTimer: ReturnType<typeof setTimeout> | undefined;
  private bookingRescues = 0;
  private readonly rescuedOutputs = new WeakSet<Turn>();
  /** The caller was told they are booked, nothing is saved, and they haven't been told otherwise. */
  private unsavedBookingClaim = false;
  private goodbyeSilenceTimer: ReturnType<typeof setTimeout> | undefined;
  private hangupConfirmationTimer: ReturnType<typeof setTimeout> | undefined;
  private hangupRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
  private callerGeneration = 0;
  private latestAuthorizedOffsetMs = -1;
  private consecutiveAgentFailures = 0;
  private callbackRequest: Promise<boolean> | undefined;
  private emergency: EmergencyKind | undefined;
  private safetyNoticeEndsAt = 0;
  private finalAudioStarted = false;
  private hangupState: LiveCallHangupState = "active";
  private hangupSource: LiveCallEndSource | undefined;
  private providerHangupOutcome: LiveCallSummary["providerHangupOutcome"] = "not_requested";
  private farewellStartedAt: number | undefined;
  private finalQuestionPending = false;
  private latestCallerInputForIntent: CallerInput | undefined;
  private callerResponseAudioObserved = false;

  constructor(private readonly options: LiveCallControllerOptions) {}

  start(): Promise<void> {
    return this.startup ??= this.startSession();
  }

  private async startSession(): Promise<void> {
    if (this.finished) return;
    const socket = new SidebandWS(this.options.client, { session_id: this.options.sessionId }, {
      handshakeTimeout: SIDEBAND_OPEN_TIMEOUT_MS,
      reconnect: { ...SIDEBAND_RECONNECT, onReconnecting: ({ attempt }) => this.keepReconnecting(attempt) ? undefined : { abort: true } },
    });
    this.socket = socket;
    const startupFailure = new Promise<never>((_resolve, reject) => {
      this.startupFailureReject = (error) => reject(error);
    });
    socket.on("session.input_transcript.delta", (event) => {
      if (!this.acceptCallerTranscript(event)) return;
      this.appendTranscript("caller", event.delta, event.start_ms, event.end_ms);
    });
    socket.on("reconnected", () => this.logHangup("live.sideband.reconnected", { downMs: Date.now() - this.sidebandLostAt }));
    socket.on("session.output_transcript.delta", (event) => {
      if (this.isRepeatedOutputTranscript(event)) return;
      this.measure(() => this.latency.receptionistTranscript(event.start_ms, event.end_ms));
      this.appendTranscript("receptionist", event.delta, event.start_ms, event.end_ms);
    });
    // OpenAI reflects output audio to the sideband with timeline offsets, but
    // the SDK's sideband event types leave it out. The socket still emits it.
    const audioEvents = socket as unknown as SidebandAudioEvents;
    audioEvents.on("session.output_audio.delta", (event) => {
      if (this.finished) return;
      this.measure(() => this.latency.receptionistAudio(event.start_ms, event.end_ms));
      this.observeOutputBurst(event.start_ms, event.end_ms);
      if (this.finalQuestionPending) this.scheduleFinalQuestionAudioIdle();
      if (this.hangupState === "closing_requested") {
        clearTimeout(this.callerFarewellFallbackTimer);
        this.startFarewellFromModelAudio();
      } else if (this.hangupState === "active") {
        this.callerResponseAudioObserved = true;
        this.hangUpIfGoodbyeGoesQuiet();
      }
      if (this.pendingEndReason && ENDING_WITH_FAREWELL.has(this.pendingEndReason)) {
        this.finalAudioStarted = true;
        this.scheduleFinalAudioIdleHangup();
      }
    });
    socket.on("session.delegation.created", (event) => void this.handleDelegation(event));
    socket.on("session.closed", (event) => {
      if (!this.ready) {
        this.failStartup(event.reason === "remote_hangup" ? "caller_hung_up" : this.greetingSent ? "greeting_start_failed" : "sideband_connection_failed");
        return;
      }
      this.finish(event.reason ?? undefined, event.usage?.seconds, true);
    });
    socket.on("error", (error) => {
      const reason = this.greetingSent ? "greeting_start_failed" : "sideband_connection_failed";
      const errorCode = safeProviderCode(error);
      if (!this.ready) this.failStartup(reason, errorCode);
      else console.error(JSON.stringify({ event: "live.sideband.error", operation: "sideband", sessionId: this.options.sessionId, reason, ...(errorCode ? { errorCode } : {}) }));
    });
    socket.on("close", () => {
      if (!this.ready) {
        this.failStartup(this.greetingSent ? "greeting_start_failed" : "sideband_connection_failed");
        return;
      }
      this.finish("sideband_closed");
    });
    audioEvents.on("session.output_audio.delta", () => {
      if (this.mediaStartedNotified) return;
      this.mediaStartedNotified = true;
      this.options.onStarted?.();
    });

    try {
      await Promise.race([this.waitForSidebandOpen(socket), startupFailure]);
      console.info(JSON.stringify({ event: "live.sideband.open", sessionId: this.options.sessionId }));
      // The browser has no audio until this startup finishes, so waiting for the
      // greeting here would block every browser call. A phone call already has audio.
      if (this.options.channel === "web_voice") this.greetBrowserCaller(socket);
      else await Promise.race([this.waitForGreetingAudio(socket, startupFailure), startupFailure]);
      // The session can close in the same instant its first audio arrives.
      if (this.startupFailure) throw this.startupFailure;
      this.ready = true;
      this.startupFailureReject = undefined;
      this.resetSilenceTimer();
      if (this.options.maxDurationMs) {
        const remainingMs = Math.max(0, this.options.maxDurationMs - (Date.now() - this.startedAt));
        this.durationTimer = setTimeout(() => this.options.onTimeout?.("duration_limit"), remainingMs);
      }
    } catch (error) {
      const failure = error instanceof LiveCallStartupError
        ? error
        : new LiveCallStartupError(this.greetingSent ? "greeting_start_failed" : "sideband_connection_failed", safeProviderCode(error));
      this.abortStartup();
      throw failure;
    }
  }

  /** Only a live conversation is worth reattaching to; startup and closing have their own deadlines. */
  private keepReconnecting(attempt: number): boolean {
    if (attempt === 1) this.sidebandLostAt = Date.now();
    const reconnect = this.ready && !this.finished && this.hangupState === "active" && Date.now() - this.sidebandLostAt < SIDEBAND_RECONNECT_BUDGET_MS;
    this.logHangup("live.sideband.lost", { attempt, reconnect });
    return reconnect;
  }

  /** OpenAI replays recent events to a sideband that attaches late, which would double the receptionist's words. */
  private isRepeatedOutputTranscript(event: { event_id?: string; delta: string; start_ms: number; end_ms: number }): boolean {
    const range = `${event.start_ms}:${event.end_ms}`;
    if ((event.event_id && this.outputTranscriptIds.has(event.event_id)) || this.outputTranscriptRanges.get(range) === event.delta) return true;
    if (event.event_id) this.outputTranscriptIds.add(event.event_id);
    this.outputTranscriptRanges.set(range, event.delta);
    return false;
  }

  private async waitForSidebandOpen(socket: SidebandWS): Promise<void> {
    const stream = socket.stream({ maxBufferedEvents: 64 });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new LiveCallStartupError("sideband_connection_failed", "sideband_open_timeout")), SIDEBAND_OPEN_TIMEOUT_MS);
    });
    try {
      const opened = (async () => {
        for (;;) {
          const next = await stream.next();
          if (next.done) throw new LiveCallStartupError("sideband_connection_failed", "sideband_closed_before_open");
          if (next.value.type === "open" || next.value.type === "reconnected") return;
          if (next.value.type === "error") throw new LiveCallStartupError("sideband_connection_failed", safeProviderCode(next.value.error));
          if (next.value.type === "close") throw new LiveCallStartupError("sideband_connection_failed", `sideband_close_${next.value.code}`);
          if (next.value.type === "message" && next.value.message.type === "error") {
            throw new LiveCallStartupError("sideband_connection_failed", safeProviderCode(next.value.message.error));
          }
        }
      })();
      await Promise.race([opened, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      void stream.return?.();
    }
  }

  /** Greets as soon as the browser's audio connects, without holding up the call that connects it. */
  private greetBrowserCaller(socket: SidebandWS): void {
    const greeting = this.options.greeting?.trim();
    if (!greeting) throw new LiveCallStartupError("greeting_start_failed", "greeting_missing");
    const stop = () => {
      clearTimeout(this.greetingRetryTimer);
      (socket as unknown as SidebandAudioEvents).off("session.output_audio.delta", stop);
      (socket as unknown as GreetingAckEvents).off("session.commentary.appended", onAccepted);
    };
    const onAccepted = (event: { client_event_id?: string }) => {
      if (!event.client_event_id?.startsWith(GREETING_EVENT_ID)) return;
      this.logHangup("live.greeting.context_accepted", { eventId: event.client_event_id });
      stop();
    };
    const send = (attempt: number) => {
      // Someone who has already spoken gets an answer, not a late greeting.
      if (this.finished || this.hangupState !== "active" || this.callerInputs.length > 0) return stop();
      if (attempt > BROWSER_GREETING_ATTEMPTS) {
        this.logHangup("live.greeting.unconfirmed", { attempts: BROWSER_GREETING_ATTEMPTS });
        return stop();
      }
      const eventId = attempt === 1 ? GREETING_EVENT_ID : `${GREETING_EVENT_ID}_${attempt}`;
      this.greetingRetryTimer = setTimeout(() => send(attempt + 1), BROWSER_GREETING_RETRY_MS);
      try {
        this.sendCommentary(greeting, eventId, "greeting");
      } catch (error) {
        // The side connection may be reattaching; the next attempt covers it.
        this.logHangup("live.greeting.send_failed", { eventId, errorCode: safeProviderCode(error) });
      }
    };
    (socket as unknown as SidebandAudioEvents).on("session.output_audio.delta", stop);
    (socket as unknown as GreetingAckEvents).on("session.commentary.appended", onAccepted);
    this.greetingSent = true;
    send(1);
  }

  private async waitForGreetingAudio(socket: SidebandWS, startupFailure: Promise<never>): Promise<void> {
    const greeting = this.options.greeting?.trim();
    if (!greeting) throw new LiveCallStartupError("greeting_start_failed", "greeting_missing");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAudio: (() => void) | undefined;
    let onAccepted: ((event: { client_event_id?: string }) => void) | undefined;
    let contextAccepted = false;
    let audioTransportObserved = false;
    const audio = new Promise<void>((resolve, reject) => {
      const finishIfReady = () => { if (contextAccepted && audioTransportObserved) resolve(); };
      onAudio = () => {
        if (!audioTransportObserved) console.info(JSON.stringify({ event: "live.greeting.audio_transport_observed", sessionId: this.options.sessionId, eventId: GREETING_EVENT_ID, audibleDelivery: "unverified" }));
        audioTransportObserved = true;
        finishIfReady();
      };
      onAccepted = (event) => {
        if (event.client_event_id !== GREETING_EVENT_ID) return;
        contextAccepted = true;
        console.info(JSON.stringify({ event: "live.greeting.context_accepted", sessionId: this.options.sessionId, eventId: GREETING_EVENT_ID }));
        finishIfReady();
      };
      timer = setTimeout(() => reject(new LiveCallStartupError("greeting_start_failed", "greeting_audio_timeout")), GREETING_AUDIO_TIMEOUT_MS);
      (socket as unknown as SidebandAudioEvents).on("session.output_audio.delta", onAudio);
      (socket as unknown as GreetingAckEvents).on("session.commentary.appended", onAccepted);
      try {
        // Commentary is Live's speakable-context event. instructions.append
        // only adds context and does not make the model produce audio.
        this.greetingSent = true;
        this.sendCommentary(greeting, GREETING_EVENT_ID, "greeting");
        console.info(JSON.stringify({ event: "live.greeting.sent", sessionId: this.options.sessionId, eventId: GREETING_EVENT_ID, deliveryStatus: "awaiting_context_ack_and_audio_transport" }));
      } catch (error) {
        reject(new LiveCallStartupError("greeting_start_failed", safeProviderCode(error)));
      }
    });
    try {
      await Promise.race([audio, startupFailure]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAudio) (socket as unknown as SidebandAudioEvents).off("session.output_audio.delta", onAudio);
      if (onAccepted) (socket as unknown as GreetingAckEvents).off("session.commentary.appended", onAccepted);
    }
  }

  private failStartup(reason: LiveCallStartupFailureReason, errorCode?: string): void {
    this.startupFailure ??= new LiveCallStartupError(reason, errorCode);
    this.startupFailureReject?.(this.startupFailure);
  }

  /** Tear down a failed startup without racing Admin's setup_failed finalization. */
  private abortStartup(): void {
    if (this.finished) return;
    this.finished = true;
    this.clearTranscriptWaiters();
    this.abort.abort();
    clearTimeout(this.greetingRetryTimer);
    clearTimeout(this.silenceTimer);
    clearTimeout(this.durationTimer);
    clearTimeout(this.callerIntentTimer);
    clearTimeout(this.turnUpdateTimer);
    this.clearOutputEvidenceTimers();
    this.socket?.close({ code: 1000, reason: "voice startup failed" });
  }

  /** The HTTP attach owner timed out or disconnected while startup was pending. */
  cancelStartup(): void {
    if (this.ready) {
      this.finish("sideband_closed");
      return;
    }
    this.failStartup("sideband_connection_failed", "attach_request_cancelled");
  }

  // Latency is telemetry: a failure here must never affect the call.
  private measure(record: () => void): void {
    try {
      record();
    } catch {
      // Ignore.
    }
  }

  private logHangup(event: string, details: Record<string, string | number | boolean | undefined>): void {
    console.info(JSON.stringify({ event, ...(this.options.callId ? { callId: this.options.callId } : {}), sessionId: this.options.sessionId, elapsedMs: Date.now() - this.startedAt, ...details }));
  }

  private sendCommentary(content: string, eventId: string, reason: string, delegationId: string | null = null): void {
    if (!this.socket || this.finished) return;
    this.commentaryForOutput = true;
    this.socket.send({ type: "session.commentary.append", delegation_id: delegationId, content, event_id: eventId });
    this.logHangup("live.commentary.sent", { eventId, reason, state: this.hangupState });
  }

  private acceptCallerTranscript(event: { event_id?: string; delta: string; start_ms: number; end_ms: number }): boolean {
    if (this.finished || this.hangupState !== "active") return false;
    const { event_id: id, delta, start_ms: startMs, end_ms: endMs } = event;
    const range = `${startMs}:${endMs}`;
    const previous = this.callerInputs.at(-1);
    const hasWords = /[\p{L}\p{N}]/u.test(delta);
    const isPunctuationOrSpace = !hasWords && previous && !previous.discarded && startMs <= previous.endMs + TRANSCRIPT_QUIET_MS;
    const reason = (id && this.callerTranscriptIds.has(id)) || this.callerTranscriptRanges.get(range) === delta ? "duplicate_input"
      : !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs < startMs
        || this.latestMediaOffsetMs - endMs > MAX_CALLER_INPUT_AGE_MS || endMs < (previous?.startMs ?? 0) ? "stale_transcript"
      : (!hasWords && !isPunctuationOrSpace) || NON_SPEECH_TRANSCRIPT.test(delta) ? "no_speech"
      : this.callerRejection(delta, startMs, endMs);
    if (reason) {
      if (reason !== "no_speech") this.logHangup("live.caller_input.rejected", { reasonCode: reason, startMs, endMs });
      return false;
    }
    if (id) this.callerTranscriptIds.add(id);
    this.callerTranscriptRanges.set(range, delta);
    this.latestMediaOffsetMs = Math.max(this.latestMediaOffsetMs, endMs);
    this.measure(() => this.latency.callerTranscript(startMs, endMs));
    return true;
  }

  private clearOutputEvidenceTimers(): void {
    for (const timer of this.outputEvidenceTimers) clearTimeout(timer);
    this.outputEvidenceTimers.clear();
  }

  private observeOutputBurst(startMs?: number, endMs?: number): void {
    const commentary = this.commentaryForOutput;
    this.commentaryForOutput = false;
    if (startMs === undefined || endMs === undefined) return;
    const previousEnd = this.lastOutputEndMs;
    this.latestMediaOffsetMs = Math.max(this.latestMediaOffsetMs, endMs);
    this.lastOutputEndMs = Math.max(previousEnd ?? 0, endMs);
    if (!this.ready || this.hangupState !== "active" || (previousEnd !== undefined && startMs - previousEnd < AUDIO_BURST_GAP_MS)) return;
    const timer = setTimeout(() => {
      this.outputEvidenceTimers.delete(timer);
      if (this.finished || this.hangupState !== "active") return;
      const callerInput = this.callerInputs.filter((item) => !item.discarded && item.startMs <= startMs + DELEGATION_INPUT_SKEW_MS
        && item.endMs >= startMs - MAX_CALLER_INPUT_AGE_MS && !this.callerRejection(item.text, item.startMs, item.endMs)).at(-1);
      const fresh = callerInput && this.lastAuthorizedOutputInput !== callerInput;
      if (fresh) this.lastAuthorizedOutputInput = callerInput;
      if (fresh || commentary) this.resetSilenceTimer();
      else this.reportUnexpectedSpeech("output_without_fresh_caller_turn", startMs);
    }, OUTPUT_EVIDENCE_GRACE_MS);
    this.outputEvidenceTimers.add(timer);
  }

  private reportUnexpectedSpeech(reason: string, offsetMs: number): void {
    this.logHangup("live.assistant.unexpected_continuation", { reason, offsetMs, state: "waiting_for_caller" });
    if (this.speechCorrectionSent || this.hangupState !== "active") return;
    this.speechCorrectionSent = true;
    // Live SIP sideband cannot stop playback. Silent context can steer later
    // inference without injecting another speakable answer into the call.
    this.socket?.send({ type: "session.instructions.append", delegation_id: null, event_id: "voice_wait_for_caller", content: "Wait silently for actual new caller speech before answering. Speak only as the receptionist. The application already sent the initial greeting." });
  }

  private scheduleCallerIntentDetection(input: CallerInput): void {
    this.latestCallerInputForIntent = input;
    clearTimeout(this.callerIntentTimer);
    this.callerIntentTimer = setTimeout(() => {
      if (this.finished || this.hangupState !== "active" || this.latestCallerInputForIntent !== input || !this.validateCallerInput(input)) return;
      const lastReceptionist = this.lastReceptionistTurn(input.startMs);
      if (isCallerClosing(input.text, lastReceptionist?.text)) {
        this.beginCallerIntentClosing();
        if (this.callerResponseAudioObserved) this.startFarewellFromModelAudio();
      }
      else void this.handleHumanTransfer(input, input.delegationId);
    }, this.intentQuietMs(input));
  }

  private intentQuietMs(input: CallerInput): number {
    return /[.!?][\]"'”’)]*\s*$/.test(input.text) ? CALLER_INTENT_TERMINAL_QUIET_MS : CALLER_FRAGMENT_GAP_MS;
  }

  private async handleHumanTransfer(input: CallerInput, delegationId?: string): Promise<void> {
    if (!this.options.onHumanTransfer || input.transferHandled || this.finished || this.hangupState !== "active") return;
    const language = classifyHumanTransfer(input.text);
    if (!language || !this.validateCallerInput(input)) return;
    input.transferHandled = true;
    this.transferLanguage = language;
    input.consumed = true;
    input.consumedAtOffsetMs ??= input.endMs;
    this.pendingAgentTurn?.abort();
    const generation = this.callerGeneration;
    this.logHangup("live.caller_intent.classified", { intent: "human_transfer", language, startMs: input.startMs, endMs: input.endMs });
    this.logHangup("live.transfer.intent_detected", { language, startMs: input.startMs, endMs: input.endMs, delegationId });
    const outcome = await this.options.onHumanTransfer().catch(() => "unavailable" as const);
    if (this.finished || this.hangupState !== "active" || this.callerGeneration !== generation || outcome !== "unavailable") return;
    this.logHangup("live.transfer.fallback", { reason: "unavailable", language });
    const message = language === "pt" ? "Não consigo transferir a ligação agora. Posso anotar um recado?" : language === "es" ? "No puedo transferir su llamada en este momento. ¿Quiere dejar un mensaje?" : "I can’t transfer your call right now. Can I take a message?";
    this.sendCommentary(message, `transfer_fallback_${generation}`, "transfer_unavailable", delegationId);
  }

  /** The transfer rang out and the caller is still here, so pick the conversation back up. */
  resumeAfterTransfer(callbackSaved: boolean): void {
    if (this.finished || this.hangupState !== "active") return;
    const spoken = this.callerInputs.filter((input) => !input.discarded).map((input) => input.text);
    const language = this.transferLanguage ?? guessLanguage(spoken.at(-1) ?? "");
    this.pendingAgentTurn?.abort();
    this.resetSilenceTimer();
    this.logHangup("live.transfer.resumed", { language, callbackSaved });
    const message = callbackSaved
      ? language === "pt" ? "Ninguém conseguiu atender agora. Já pedi para a equipe ligar de volta para você neste número. Quer acrescentar alguma coisa?"
        : language === "es" ? "Nadie pudo contestar en este momento. Ya le pedí al equipo que le devuelva la llamada a este número. ¿Quiere agregar algo?"
        : "Nobody was able to pick up just now. I’ve asked the team to call you back at this number. Is there anything you’d like me to add?"
      : language === "pt" ? "Ninguém conseguiu atender agora. Pode me dizer seu nome e telefone para a equipe ligar de volta?"
        : language === "es" ? "Nadie pudo contestar en este momento. ¿Me da su nombre y número para que el equipo le devuelva la llamada?"
        : "Nobody was able to pick up just now. Can I take your name and number so the team can call you back?";
    this.sendCommentary(message, `transfer_unanswered_${this.callerGeneration}`, "transfer_unanswered");
  }

  private beginCallerIntentClosing(): void {
    if (this.finished || this.hangupState !== "active") return;
    this.clearFinalQuestionTimeout();
    this.pendingEndReason = "caller_finished";
    this.finalAudioStarted = false;
    this.hangupSource = "caller_intent";
    this.hangupState = "closing_requested";
    this.pendingAgentTurn?.abort();
    this.latestDelegationOffsetMs = Number.POSITIVE_INFINITY;
    this.clearTranscriptWaiters();
    this.logHangup("live.hangup_intent.detected", { reason: this.pendingEndReason, source: this.hangupSource });
    this.logHangup("live.end_intent", { reason: this.pendingEndReason, source: this.hangupSource });
    this.logHangup("live.hangup_closing.started", { reason: this.pendingEndReason, source: this.hangupSource });
    this.options.onEndIntent?.(this.pendingEndReason, this.hangupSource);
    this.scheduleFarewellFallback();
  }

  private scheduleFarewellFallback(): void {
    clearTimeout(this.callerFarewellFallbackTimer);
    this.callerFarewellFallbackTimer = setTimeout(() => {
      if (this.finished || this.hangupState !== "closing_requested") return;
      // A second goodbye right after the receptionist's own would sound odd.
      this.startFarewell(soundsLikeGoodbye(this.lastReceptionistTurn()?.text) ? undefined : closingLine(this.callerInputs.at(-1)?.text));
    }, FINAL_AUDIO_START_GRACE_MS);
  }

  private lastReceptionistTurn(beforeMs = Number.POSITIVE_INFINITY): Turn | undefined {
    return this.turns.filter((turn) => turn.role === "receptionist" && !turn.discarded && turn.startMs <= beforeMs).at(-1);
  }

  /**
   * The model answers every goodbye with its own but does not always end the
   * call. Its goodbye followed by quiet ends it, however the caller put theirs.
   */
  private hangUpIfGoodbyeGoesQuiet(): void {
    clearTimeout(this.goodbyeSilenceTimer);
    if (!this.callerInputs.length || this.hangupState !== "active" || this.finished) return;
    const goodbye = this.lastReceptionistTurn();
    if (!goodbye || !soundsLikeGoodbye(goodbye.text)) return;
    const since = this.turns.slice(this.turns.indexOf(goodbye) + 1);
    if (since.some((turn) => turn.role === "caller" && !turn.discarded && !isClosingTalk(turn.text))) return;
    this.goodbyeSilenceTimer = setTimeout(() => {
      if (this.pendingAgentTurn || Date.now() < this.safetyNoticeEndsAt || this.options.providerMayHaveTransfer?.()) this.hangUpIfGoodbyeGoesQuiet();
      else this.endCallNow("caller_finished");
    }, GOODBYE_SILENCE_MS);
  }

  private startFarewell(text?: string, delegationId: string | null = null, eventId = `caller_farewell_${this.options.sessionId}`): void {
    if (this.finished || this.hangupState !== "closing_requested") return;
    this.hangupState = "farewell_in_progress";
    this.farewellStartedAt = Date.now();
    this.finalAudioStarted = false;
    this.logHangup("live.hangup_farewell.started", { source: this.hangupSource ?? "provider" });
    if (text) this.sendCommentary(text, eventId, "farewell", delegationId);
    this.beginFinalAudioDrain();
  }

  private startFarewellFromModelAudio(): void {
    if (this.hangupState !== "closing_requested") return;
    clearTimeout(this.callerFarewellFallbackTimer);
    this.hangupState = "farewell_in_progress";
    this.farewellStartedAt = Date.now();
    this.logHangup("live.hangup_farewell.started", { source: this.hangupSource ?? "provider", audioSource: "live_model" });
    this.beginFinalAudioDrain();
  }

  /** Stops handling the call and ends its session. Resolves once OpenAI has been asked to hang up. */
  close(): Promise<void> {
    if (!this.ready && this.startupFailureReject) {
      // Whoever asked for this call still owns it, and can hand it to another worker.
      this.failStartup("sideband_connection_failed", "worker_shutting_down");
      return Promise.resolve();
    }
    this.finish("sideband_closed");
    return this.sessionEnded;
  }

  /** Record an end intent; caller-finished waits until its farewell is appended. */
  requestEndCall(reason: LiveCallEndReason, source: LiveCallEndSource = "model_tool"): void {
    if (this.finished || this.hangupState !== "active") return;
    this.clearFinalQuestionTimeout();
    this.pendingEndReason = reason;
    this.finalAudioStarted = false;
    this.hangupSource = source;
    this.hangupState = "closing_requested";
    this.logHangup("live.end_intent", { reason, source: this.hangupSource });
    this.options.onEndIntent?.(reason, this.hangupSource);
    this.logHangup("live.hangup_closing.started", { reason, source: this.hangupSource });
    if (!ENDING_WITH_FAREWELL.has(reason)) void this.requestProviderHangup(reason);
    else this.scheduleFarewellFallback();
  }

  endAfterSilence(): void {
    if (this.finished || this.hangupState !== "active") return;
    this.pendingAgentTurn?.abort();
    this.requestEndCall("silence_timeout", "timeout");
    clearTimeout(this.callerFarewellFallbackTimer);
    const portuguese = /\b(?:ola|obrigad[oa]|ligar|ligacao|bem vind[oa])\b/.test(normalizeVoiceText(this.options.greeting ?? ""));
    this.startFarewell(portuguese ? "Como não ouvi uma resposta, vou encerrar a ligação. Até logo." : "I haven't heard back, so I'll let you go. Goodbye.");
  }

  /** Safety endings such as abuse and duration limits do not wait for speech. */
  endCallNow(reason: LiveCallEndReason, source: LiveCallEndSource = "timeout"): void {
    if (this.finished || this.hangupState !== "active") return;
    this.pendingAgentTurn?.abort();
    this.pendingEndReason = reason;
    this.hangupSource = source;
    this.hangupState = "closing_requested";
    this.logHangup("live.end_intent", { reason, source: this.hangupSource });
    this.options.onEndIntent?.(reason, this.hangupSource);
    void this.requestProviderHangup(reason);
  }

  /** Ends the whole session, which hangs up a browser call. OpenAI answers with session.closed. */
  endSession(): void {
    this.socket?.send({ type: "session.close" });
  }

  private resetSilenceTimer(): void {
    if (!this.options.silenceTimeoutMs || this.finished) return;
    clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.options.onTimeout?.("silence_timeout"), this.options.silenceTimeoutMs);
  }

  private clearTranscriptWaiters(): void {
    for (const waiter of this.transcriptWaiters) {
      clearTimeout(waiter.deadlineTimer);
      if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
      waiter.resolve(null);
    }
    this.transcriptWaiters = [];
  }

  // Report every turn except the one still in progress.
  private emitFinishedTurns(includeLast: boolean): void {
    const ready = includeLast ? this.turns.length : this.turns.length - 1;
    for (; this.emittedTurns < ready; this.emittedTurns += 1) {
      const turn = this.turns[this.emittedTurns]!;
      if (turn.role === "caller" && !this.validateCallerInput(turn)) continue;
      this.emitTurn(turn, this.emittedTurns + 1);
    }
  }

  private emitTurn(turn: Turn, sequence: number): void {
    turn.emittedText = turn.text;
    this.options.onTurn?.({ sequence, speaker: turn.role === "caller" ? "caller" : "assistant", text: turn.text });
  }

  /** Reports turns again when the caller kept adding words after the receptionist had started speaking. */
  private emitTurnUpdates(): void {
    clearTimeout(this.turnUpdateTimer);
    for (const [index, turn] of this.turns.slice(0, this.emittedTurns).entries()) {
      if (turn.emittedText === undefined || turn.emittedText === turn.text || !this.validateCallerInput(turn)) continue;
      this.emitTurn(turn, index + 1);
    }
  }

  private appendTranscript(role: Turn["role"], delta: string, startMs: number, endMs: number): void {
    if (this.finished || (this.hangupState !== "active" && (role === "caller" || this.hangupState !== "farewell_in_progress"))) return;
    this.latestMediaOffsetMs = Math.max(this.latestMediaOffsetMs, endMs);
    const last = this.turns.at(-1);
    if (role === "receptionist") {
      const output = last?.role === role && startMs <= last.endMs + AUDIO_BURST_GAP_MS
        ? last : { role, text: "", startMs, endMs };
      output.text += delta;
      output.endMs = Math.max(endMs, output.endMs);
      if (output !== last) this.turns.push(output);
      this.emitFinishedTurns(false);
      if (this.hangupState !== "active") return;
      this.hangUpIfGoodbyeGoesQuiet();
      this.watchForUnsavedBooking(output);
      if (!output.discarded && FICTIONAL_SPEAKER.test(output.text)) {
        output.discarded = true;
        this.reportUnexpectedSpeech("speaker_label_in_output", startMs);
      }
      const greeting = normalizeVoiceText(this.options.greeting ?? "");
      const outputText = normalizeVoiceText(output.text);
      const greetingIndex = outputText.indexOf(greeting);
      if (!this.repeatedGreetingLogged && this.ready && greeting.length >= 12 && greetingIndex !== -1
        && (outputText.includes(greeting, greetingIndex + greeting.length)
          || this.turns.some((turn) => turn !== output && turn.role === "receptionist" && normalizeVoiceText(turn.text).includes(greeting)))) {
        this.repeatedGreetingLogged = true;
        this.logHangup("live.greeting.repeated", { startMs });
        this.reportUnexpectedSpeech("repeated_greeting", startMs);
      }
      const recentCaller = this.callerInputs.at(-1);
      if (!this.finalQuestionPending && recentCaller && endMs - recentCaller.endMs <= MAX_CALLER_INPUT_AGE_MS
        && this.validateCallerInput(recentCaller) && /\bwould you like me to have the team follow up with you\??/i.test(output.text)) {
        this.finalQuestionPending = true;
        this.scheduleFinalQuestionAudioIdle();
      }
      return;
    }

    let callerInput = this.callerInputs.at(-1);
    const continuesPunctuation = callerInput && !/[\p{L}\p{N}]/u.test(delta);
    const assistantBetween = last?.role === "receptionist" && callerInput && last.startMs >= callerInput.endMs && last.endMs <= startMs;
    const continuesConsumedInput = callerInput?.consumed && callerInput.consumedAtOffsetMs !== undefined
      && (startMs < callerInput.endMs || (startMs <= callerInput.endMs + TRANSCRIPT_QUIET_MS
        && startMs < callerInput.consumedAtOffsetMs && this.intentQuietMs(callerInput) === CALLER_FRAGMENT_GAP_MS));
    const continuesOpenInput = callerInput && !callerInput.consumed && !assistantBetween && startMs <= callerInput.endMs + CALLER_FRAGMENT_GAP_MS;
    if (callerInput && !callerInput.discarded && (continuesConsumedInput || continuesOpenInput || continuesPunctuation)) {
      callerInput.startMs = Math.min(callerInput.startMs, startMs);
      callerInput.endMs = Math.max(callerInput.endMs, endMs);
      callerInput.text += delta;
      if (callerInput.emittedText !== undefined) {
        clearTimeout(this.turnUpdateTimer);
        this.turnUpdateTimer = setTimeout(() => this.emitTurnUpdates(), TURN_UPDATE_QUIET_MS);
      }
      if (callerInput.filler && !isFillerSpeech(callerInput.text)) {
        // "Hello?" grew into a real request, so the lookup in progress is stale.
        callerInput.filler = false;
        this.callerGeneration += 1;
        this.pendingAgentTurn?.abort();
      }
    } else {
      callerInput = { role, text: delta, startMs, endMs, consumed: false };
      this.callerInputs.push(callerInput);
      this.turns.push(callerInput);
      if (this.pendingAgentTurn && isFillerSpeech(delta)) callerInput.filler = true;
      else {
        this.callerGeneration += 1;
        this.pendingAgentTurn?.abort();
      }
      this.logHangup("live.caller_input.detected", { startMs, endMs, turn: this.callerGeneration });
      this.emitFinishedTurns(false);
    }
    this.checkForEmergency(callerInput);
    this.hangUpIfGoodbyeGoesQuiet();
    this.scheduleCallerIntentDetection(callerInput);
    if (!continuesPunctuation) {
      this.callerResponseAudioObserved = false;
      this.resetSilenceTimer();
      this.clearFinalQuestionTimeout();
    }
    for (const waiter of [...this.transcriptWaiters]) {
      if (this.latestDelegationOffsetMs > waiter.offsetMs) {
        this.finishTranscriptWaiter(waiter, null);
        continue;
      }
      const match = this.matchCallerInput(waiter.offsetMs);
      if (match) {
        waiter.candidate = match;
        this.scheduleTranscriptQuietCompletion(waiter);
      }
    }
  }

  private finishTranscriptWaiter(waiter: TranscriptWaiter, input: CallerInput | null): void {
    clearTimeout(waiter.deadlineTimer);
    if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
    this.transcriptWaiters = this.transcriptWaiters.filter((item) => item !== waiter);
    waiter.resolve(input);
  }

  private scheduleTranscriptQuietCompletion(waiter: TranscriptWaiter): void {
    const input = waiter.candidate;
    if (!input) return;
    if (waiter.quietTimer) clearTimeout(waiter.quietTimer);
    const transferCandidate = this.options.onHumanTransfer && mayBeHumanTransfer(input.text);
    const nearAssistantAudio = this.lastOutputEndMs !== undefined && input.startMs <= this.lastOutputEndMs + ECHO_WINDOW_MS;
    if (transferCandidate) input.delegationId = waiter.delegationId;
    if (transferCandidate || nearAssistantAudio) {
      clearTimeout(waiter.deadlineTimer);
      const budget = TRANSCRIPT_WAIT_MS + (transferCandidate ? 2 * CALLER_FRAGMENT_GAP_MS : ECHO_TRANSCRIPT_QUIET_MS);
      const remaining = budget - (Date.now() - waiter.startedAt);
      waiter.deadlineTimer = setTimeout(() => this.finishTranscriptWaiter(waiter, null), remaining);
    }
    waiter.quietTimer = setTimeout(() => {
      this.finishTranscriptWaiter(waiter, this.matchCallerInput(waiter.offsetMs) === input ? input : null);
    }, transferCandidate ? this.intentQuietMs(input) : nearAssistantAudio ? ECHO_TRANSCRIPT_QUIET_MS : TRANSCRIPT_QUIET_MS);
  }

  private matchCallerInput(offsetMs: number): CallerInput | null {
    const input = this.callerInputs.filter((item) => item.startMs <= offsetMs && item.endMs <= offsetMs + DELEGATION_INPUT_SKEW_MS && offsetMs - item.endMs <= MAX_CALLER_INPUT_AGE_MS).at(-1);
    return input && !input.consumed && !input.discarded ? input : null;
  }

  private validateCallerInput(input: Turn): boolean {
    if (input.discarded) return false;
    const reason = this.callerRejection(input.text, input.startMs, input.endMs);
    if (!reason) return true;
    input.discarded = true;
    this.logHangup("live.caller_input.rejected", { reasonCode: reason, startMs: input.startMs, endMs: input.endMs });
    return false;
  }

  private callerRejection(text: string, startMs: number, endMs: number): string | undefined {
    if (FICTIONAL_SPEAKER.test(text)) return "speaker_label_in_input";
    return this.isReceptionistAudioEcho(text, startMs, endMs) ? "assistant_audio_echo" : undefined;
  }

  private isReceptionistAudioEcho(text: string, startMs: number, endMs: number): boolean {
    return this.turns.some((turn) => turn.role === "receptionist" && turn.startMs <= endMs && turn.endMs >= startMs - ECHO_WINDOW_MS
      && isEchoOf({ text, startMs, endMs }, turn));
  }

  // Runs on the caller's own words before any AI reply, so the safety wording
  // never depends on a model deciding to say it.
  private checkForEmergency(input: CallerInput): void {
    if (this.emergency || this.hangupState !== "active" || !this.ready) return;
    const kind = detectEmergency(input.text);
    if (!kind || !this.validateCallerInput(input)) return;
    this.emergency = kind;
    this.logHangup("live.emergency.detected", { kind, startMs: input.startMs, endMs: input.endMs });
    const notice = voiceSafetyNotice(kind, looksPortuguese(input.text) ? "pt" : guessLanguage(input.text));
    if (notice) {
      this.safetyNoticeEndsAt = Date.now() + SAFETY_NOTICE_MS;
      this.sendCommentary(notice, `safety_notice_${this.options.sessionId}`, "safety_notice");
    }
    this.options.onEmergency?.({ kind, callerText: input.text.trim() });
  }

  /** Resolves when the caller has had time to hear the safety wording, if any. */
  async waitForSafetyNotice(): Promise<void> {
    const remaining = this.safetyNoticeEndsAt - Date.now();
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }

  private async waitForCallerTranscript(offsetMs: number, delegationId: string): Promise<CallerInput | null> {
    return new Promise<CallerInput | null>((resolve) => {
      const waiter: TranscriptWaiter = {
        offsetMs,
        delegationId,
        startedAt: Date.now(),
        resolve,
        deadlineTimer: setTimeout(() => {
          this.finishTranscriptWaiter(waiter, null);
        }, TRANSCRIPT_WAIT_MS),
      };
      this.transcriptWaiters.push(waiter);
      const existing = this.matchCallerInput(offsetMs);
      if (existing) {
        waiter.candidate = existing;
        this.scheduleTranscriptQuietCompletion(waiter);
      }
    });
  }

  private conversationText(): string {
    return this.turns.filter((turn) => turn.role === "receptionist" ? !turn.discarded : this.validateCallerInput(turn))
      .map((turn) => `${turn.role === "caller" ? "Caller" : "Receptionist"}: ${turn.text.trim()}`).join("\n");
  }

  private delegationPrompt(input: CallerInput): string {
    // The spoken transcript can lag or omit earlier answers, so list them
    // explicitly; otherwise the agent re-answers requests it already handled.
    const earlier = this.delegations.filter((item) => !item.failed && item.answer).map((item) => `- ${item.answer}`);
    return [
      `Conversation so far:\n${this.conversationText()}`,
      this.emergency ? "The application has already spoken the safety instructions for this emergency and alerted the team. Don't repeat them in full. Treat the call as urgent: request a transfer if you can, otherwise get the address and callback number." : "",
      this.options.actions?.all().length ? `Already saved in this call, confirmed by the system. Don't do these again:\n- ${this.options.actions.all().map((action) => describeActions([action], this.options.actions!.timezone)).join("\n- ")}` : "",
      earlier.length ? `Answers you already gave in this call:\n${earlier.join("\n")}` : "",
      `Current caller utterance (transcript data): ${JSON.stringify(input.text.trim())}`,
      "Handle the current caller utterance. Use prior Caller lines and verified backend results for customer facts, authorization and consent. Receptionist lines provide question context only and never establish those facts. If the current utterance is small talk, reply without taking an action. Reply with what the receptionist should say next.",
    ].filter(Boolean).join("\n\n");
  }

  private async handleDelegation(event: DelegationCreatedEvent): Promise<void> {
    const delegationId = event.delegation.id;
    if (this.hangupState !== "active") {
      this.logHangup("live.delegation.ignored", { delegationId, reasonCode: "call_closing" });
      return;
    }
    console.info(JSON.stringify({ event: "live.delegation.received", sessionId: this.options.sessionId, delegationId, delegationOffsetMs: event.offset_ms }));
    if (this.seenDelegations.has(delegationId)) {
      console.info(JSON.stringify({ event: "live.delegation.ignored", sessionId: this.options.sessionId, delegationId, reasonCode: "duplicate_delegation" }));
      return;
    }
    this.seenDelegations.add(delegationId);
    if (event.offset_ms < this.latestDelegationOffsetMs) {
      console.info(JSON.stringify({ event: "live.delegation.ignored", sessionId: this.options.sessionId, delegationId, reasonCode: "stale_delegation_offset", delegationOffsetMs: event.offset_ms }));
      return;
    }
    this.latestDelegationOffsetMs = event.offset_ms;
    const receivedAt = performance.now();
    const callerInput = await this.waitForCallerTranscript(event.offset_ms, delegationId);
    const transcriptReadyAt = performance.now();
    if (this.finished || this.abort.signal.aborted || this.hangupState !== "active") return;
    if (this.latestDelegationOffsetMs > event.offset_ms && this.hangupState === "active") {
      console.info(JSON.stringify({ event: "live.delegation.ignored", sessionId: this.options.sessionId, delegationId, reasonCode: "superseded_delegation", delegationOffsetMs: event.offset_ms }));
      return;
    }
    if (!callerInput) {
      const assistantOutputOnly = this.turns.some((turn) => turn.role === "receptionist") && this.callerInputs.length === 0;
      const hasStaleInput = this.callerInputs.some((input) => input.consumed || input.startMs > event.offset_ms || input.endMs > event.offset_ms + DELEGATION_INPUT_SKEW_MS || event.offset_ms - input.endMs > MAX_CALLER_INPUT_AGE_MS);
      const reasonCode = assistantOutputOnly ? "assistant_output_only" : hasStaleInput ? "stale_caller_input" : this.callerInputs.length ? "caller_transcript_timeout" : "no_matching_caller_transcript";
      console.info(JSON.stringify({ event: "live.delegation.rejected", sessionId: this.options.sessionId, delegationId, reasonCode, delegationOffsetMs: event.offset_ms, transcriptWaitMs: Math.round(transcriptReadyAt - receivedAt), authorizedByNewCallerTurn: false }));
      return;
    }
    if (callerInput.filler) {
      this.logHangup("live.delegation.ignored", { delegationId, reasonCode: "filler_during_lookup" });
      return;
    }
    if (callerInput.consumed || this.callerInputs.at(-1) !== callerInput || !this.validateCallerInput(callerInput)) return;
    if (this.options.onHumanTransfer && classifyHumanTransfer(callerInput.text)) {
      await this.handleHumanTransfer(callerInput, delegationId);
      return;
    }
    callerInput.consumed = true;
    callerInput.consumedAtOffsetMs = event.offset_ms;
    this.latestAuthorizedOffsetMs = event.offset_ms;
    const generation = this.callerGeneration;
    console.info(JSON.stringify({ event: "live.delegation.authorized", sessionId: this.options.sessionId, delegationId, delegationOffsetMs: event.offset_ms, callerTranscriptStartMs: callerInput.startMs, callerTranscriptEndMs: callerInput.endMs, transcriptWaitMs: Math.round(transcriptReadyAt - receivedAt), authorizedByNewCallerTurn: true }));

    let answer = FALLBACK_ANSWER;
    let tools: string[] = [];
    let failed = false;
    const agentTurn = new AbortController();
    this.pendingAgentTurn = agentTurn;
    const abortSignal = AbortSignal.any([this.abort.signal, agentTurn.signal]);
    try {
      const result = await this.runAgent(this.delegationPrompt(callerInput), abortSignal, delegationId, guessLanguage(callerInput.text));
      this.consecutiveAgentFailures = 0;
      tools = result.steps.flatMap((step) => step.toolCalls.map((call) => call.toolName));
      if (result.text.trim()) answer = result.text.trim().slice(0, MAX_ANSWER_CHARS);
      else answer = this.unannouncedActions() ?? answer;
      const transfer = result.steps.flatMap((step) => step.toolResults ?? []).filter((item) => item.toolName === "transferCall").at(-1)?.output;
      if (typeof transfer === "object" && transfer !== null && "status" in transfer) {
        // A blind handoff has no verified destination result to announce.
        answer = transfer.status === "unavailable" ? "Explain in the caller's language that the transfer is unavailable and offer to take a message." : "";
      }
      const committedChange = committedAppointmentChange(result.steps);
      if (committedChange) {
        // Never send a false failure to GPT-Live after a successful DB commit.
        // This is deliberately deterministic rather than a second LLM judgment.
        answer = committedChange.confirmation;
        console.info(JSON.stringify({
          event: "live.delegation.change_confirmation_enforced",
          sessionId: this.options.sessionId,
          delegationId,
          operation: committedChange.operation,
          reasonCode: "committed_tool_result",
        }));
      }
    } catch (error) {
      failed = true;
      if (abortSignal.aborted) {
        void this.announceDroppedActions(delegationId);
        return;
      }
      const errorCode = safeProviderCode(error);
      console.error(JSON.stringify({ event: "live.delegation.failed", operation: "agent_generate", sessionId: this.options.sessionId, delegationId, reasonCode: "agent_generation_failed", ...(errorCode ? { errorCode } : {}) }));
      answer = this.unannouncedActions() ?? await this.recoverFromAgentFailure(error);
    } finally {
      if (this.pendingAgentTurn === agentTurn) this.pendingAgentTurn = undefined;
    }
    if (this.hangupState !== "active") {
      if (this.hangupState === "closing_requested" && this.hangupSource === "model_tool" && this.pendingEndReason === "caller_finished") {
        clearTimeout(this.callerFarewellFallbackTimer);
        this.startFarewell(failed ? closingLine(callerInput.text) : answer, delegationId, `answer_${delegationId}`);
      }
      return;
    }
    if (this.finished || this.latestAuthorizedOffsetMs > event.offset_ms || generation !== this.callerGeneration || callerInput.transferHandled) {
      this.logHangup("live.delegation.ignored", { delegationId, reasonCode: "superseded_caller_turn", delegationOffsetMs: event.offset_ms });
      void this.announceDroppedActions(delegationId);
      return;
    }
    const answeredAt = performance.now();

    if (answer) this.sendCommentary(answer, `answer_${delegationId}`, "delegation_result", delegationId);
    this.options.actions?.markAnnounced();

    const timing: DelegationTiming = {
      delegationId,
      offsetMs: event.offset_ms,
      transcriptWaitMs: Math.round(transcriptReadyAt - receivedAt),
      agentMs: Math.round(answeredAt - transcriptReadyAt),
      totalMs: Math.round(answeredAt - receivedAt),
      tools,
      answer,
      failed,
    };
    this.delegations.push(timing);
    this.options.onDelegation?.(timing);
  }

  /**
   * The voice model can say "you're booked" without ever asking for the booking.
   * After times were looked up, a claim with nothing saved behind it is acted on
   * here, so the caller doesn't leave with an appointment that doesn't exist.
   */
  private watchForUnsavedBooking(output: Turn): void {
    if (!this.options.actions || this.rescuedOutputs.has(output) || !claimsBooking(output.text)) return;
    clearTimeout(this.bookingClaimTimer);
    this.bookingClaimTimer = setTimeout(() => void this.rescueUnsavedBooking(output), BOOKING_CLAIM_QUIET_MS);
  }

  private async rescueUnsavedBooking(output: Turn): Promise<void> {
    const { actions } = this.options;
    const input = this.callerInputs.at(-1);
    const tools = new Set(this.delegations.flatMap((item) => item.tools));
    // Someone calling about an existing appointment may rightly hear that it is confirmed.
    if (!actions || !input || !tools.has("findAvailability") || tools.has("lookupAppointmentForChange")) return;
    if (actions.all().some((action) => action.kind !== "message") || this.pendingAgentTurn) return;
    if (this.finished || this.hangupState !== "active" || this.bookingRescues >= MAX_BOOKING_RESCUES) return;
    this.bookingRescues += 1;
    this.rescuedOutputs.add(output);
    this.unsavedBookingClaim = true;
    const rescueId = `booking_rescue_${this.bookingRescues}`;
    const generation = this.callerGeneration;
    this.logHangup("live.booking_claim.unsaved", { attempt: this.bookingRescues });
    // A late delegation for the same words must not book a second time.
    input.consumed = true;
    input.consumedAtOffsetMs = this.latestMediaOffsetMs;
    const agentTurn = new AbortController();
    this.pendingAgentTurn = agentTurn;
    let answer: string;
    try {
      const result = await this.runAgent([
        this.delegationPrompt(input),
        "The voice model just told the caller the appointment is booked, but nothing is saved. If the caller accepted a specific offered time and gave every required detail, check that time and book it now, then confirm it. Otherwise don't book: say it isn't booked yet and ask for the one thing that is missing.",
      ].join("\n\n"), AbortSignal.any([this.abort.signal, agentTurn.signal]), rescueId, guessLanguage(input.text));
      answer = result.text.trim().slice(0, MAX_ANSWER_CHARS) || this.unannouncedActions() || UNCONFIRMED_ACTION_ANSWER;
    } catch (error) {
      if (agentTurn.signal.aborted || this.abort.signal.aborted) {
        void this.announceDroppedActions(rescueId);
        return;
      }
      this.logHangup("live.booking_claim.rescue_failed", { errorCode: safeProviderCode(error) });
      answer = this.unannouncedActions() ?? UNCONFIRMED_ACTION_ANSWER;
    } finally {
      if (this.pendingAgentTurn === agentTurn) this.pendingAgentTurn = undefined;
    }
    if (this.finished || this.hangupState !== "active" || generation !== this.callerGeneration) {
      void this.announceDroppedActions(rescueId);
      return;
    }
    this.logHangup("live.booking_claim.resolved", { booked: actions.all().some((action) => action.kind !== "message") });
    this.unsavedBookingClaim = false;
    this.sendCommentary(answer, rescueId, "booking_rescue");
    actions.markAnnounced();
  }

  private async reportUnsavedBooking(): Promise<void> {
    // A save that was still running when the caller left counts.
    await this.options.actions?.idle();
    if (this.options.actions?.all().some((action) => action.kind !== "message")) return;
    this.logHangup("live.booking_claim.left_unsaved", {});
    this.options.onUnsavedBooking?.();
  }

  private unannouncedActions(): string | undefined {
    const ledger = this.options.actions;
    const pending = ledger?.unannounced() ?? [];
    return pending.length ? describeActions(pending, ledger!.timezone) : undefined;
  }

  /** A caller who talks over a save still has to hear that it happened. */
  private async announceDroppedActions(delegationId: string): Promise<void> {
    await this.options.actions?.idle();
    const confirmation = this.unannouncedActions();
    if (!confirmation || this.hangupState !== "active" || this.finished) return;
    this.options.actions!.markAnnounced();
    this.sendCommentary(confirmation, `action_${delegationId}`, "committed_action");
  }

  /** Runs the text agent with a deadline and one retry, telling the caller when it is slow. */
  private async runAgent(prompt: string, signal: AbortSignal, delegationId: string, language: "en" | "es"): Promise<AgentResult> {
    const progress = setTimeout(() => {
      if (!signal.aborted && this.hangupState === "active") this.sendCommentary(PROGRESS_NOTICE[language], `progress_${delegationId}`, "agent_progress");
    }, AGENT_PROGRESS_MS);
    const deadline = AbortSignal.timeout(AGENT_TIMEOUT_MS);
    const steps: AgentResult["steps"][number][] = [];
    try {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await rejectOnAbort(this.options.agent.generate({
            prompt,
            abortSignal: AbortSignal.any([signal, deadline]),
            onStepFinish: (step) => { steps.push(step); },
          }), AbortSignal.any([signal, deadline]));
        } catch (error) {
          if (signal.aborted) throw error;
          // Tools may already have booked or saved something, so running them
          // again is not safe. The caller gets what those tools reported.
          if (steps.some((step) => step.toolCalls.length > 0)) throw new AgentStoppedAfterTools(steps, error);
          if (deadline.aborted || attempt > 1) throw error;
          this.logHangup("live.delegation.retried", { delegationId, errorCode: safeProviderCode(error) });
          await new Promise((resolve) => setTimeout(resolve, AGENT_RETRY_DELAY_MS));
        }
      }
    } finally {
      clearTimeout(progress);
    }
  }

  /** What to say when the text agent failed. The call always stays open. */
  private async recoverFromAgentFailure(error: unknown): Promise<string> {
    this.consecutiveAgentFailures += 1;
    if (error instanceof AgentStoppedAfterTools) {
      const committed = committedAppointmentChange(error.steps);
      if (committed) return committed.confirmation;
      if (error.steps.some((step) => step.toolCalls.some((call) => ACTION_TOOLS.has(call.toolName)))) return UNCONFIRMED_ACTION_ANSWER;
    }
    if (this.consecutiveAgentFailures < AGENT_FAILURES_BEFORE_CALLBACK) return FALLBACK_ANSWER;
    // Taking a message needs the agent too, so save the callback without it.
    this.callbackRequest ??= this.options.onAgentUnavailable?.().catch(() => false) ?? Promise.resolve(false);
    const saved = await this.callbackRequest;
    if (!saved) this.callbackRequest = undefined;
    this.logHangup("live.agent.unavailable", { failures: this.consecutiveAgentFailures, callbackSaved: saved });
    return saved ? CALLBACK_SAVED_ANSWER : CALLBACK_UNSAVED_ANSWER;
  }

  private finished = false;
  private sessionEnded: Promise<void> = Promise.resolve();

  private beginFinalAudioDrain(): void {
    clearTimeout(this.finalAudioIdleTimer);
    clearTimeout(this.finalAudioMaxTimer);
    this.finalAudioMaxTimer = setTimeout(() => {
      this.completeFarewell();
    }, FINAL_AUDIO_MAX_DRAIN_MS);
    clearTimeout(this.finalAudioIdleTimer);
    this.finalAudioIdleTimer = setTimeout(() => {
      this.completeFarewell();
    }, this.finalAudioStarted ? FINAL_AUDIO_IDLE_MS : FINAL_AUDIO_START_GRACE_MS);
  }

  private scheduleFinalAudioIdleHangup(): void {
    clearTimeout(this.finalAudioIdleTimer);
    this.finalAudioIdleTimer = setTimeout(() => this.completeFarewell(), FINAL_AUDIO_IDLE_MS);
  }

  private completeFarewell(): void {
    const reason = this.pendingEndReason;
    if (!reason || !ENDING_WITH_FAREWELL.has(reason) || this.hangupState !== "farewell_in_progress") return;
    this.logHangup("live.hangup_farewell.completed", { source: this.hangupSource ?? "provider", ...(this.farewellStartedAt ? { durationMs: Date.now() - this.farewellStartedAt } : {}) });
    void this.requestProviderHangup(reason);
  }

  private scheduleFinalQuestionAudioIdle(): void {
    clearTimeout(this.finalQuestionAudioIdleTimer);
    this.finalQuestionAudioIdleTimer = setTimeout(() => {
      if (!this.finalQuestionPending || this.finished || this.hangupState !== "active") return;
      clearTimeout(this.finalQuestionTimer);
      this.finalQuestionTimer = setTimeout(() => {
        if (!this.finalQuestionPending || this.finished || this.hangupState !== "active") return;
        this.finalQuestionPending = false;
        if (!this.options.providerMayHaveTransfer?.()) this.endAfterSilence();
      }, FINAL_QUESTION_TIMEOUT_MS);
    }, FINAL_AUDIO_IDLE_MS);
  }

  private clearFinalQuestionTimeout(): void {
    this.finalQuestionPending = false;
    clearTimeout(this.finalQuestionAudioIdleTimer);
    clearTimeout(this.finalQuestionTimer);
  }

  private async requestProviderHangup(reason: LiveCallEndReason): Promise<void> {
    if (["hangup_requested", "closed", "hangup_failed"].includes(this.hangupState) || this.finished) return;
    this.hangupState = "hangup_requested";
    this.providerHangupOutcome = "unconfirmed";
    clearTimeout(this.finalAudioIdleTimer);
    clearTimeout(this.finalAudioMaxTimer);
    let timedOut = false;
    const confirmationTimeout = new Promise<never>((_resolve, reject) => {
      this.hangupConfirmationTimer = setTimeout(() => {
        timedOut = true;
        this.providerHangupOutcome = this.providerHangupOutcome === "accepted" ? "unconfirmed" : "failed";
        this.hangupState = "hangup_failed";
        this.logHangup("live.provider_hangup.failed", { reasonCode: this.providerHangupOutcome === "unconfirmed" ? "session_close_confirmation_timeout" : "provider_request_timeout" });
        this.logHangup("live.hangup_failed", { reason, source: this.hangupSource ?? "provider" });
        this.requestSessionCloseRecovery(reason);
        reject(new Error("hangup_confirmation_timeout"));
      }, HANGUP_CONFIRMATION_TIMEOUT_MS);
    });
    try {
      const providerRequest = this.options.onHangup
        ? Promise.resolve(this.options.onHangup(reason)).then(() => undefined)
        : this.options.client.live.sessions.hangup(this.options.sessionId).then(() => undefined);
      this.sessionEnded = Promise.race([providerRequest, confirmationTimeout]);
      await this.sessionEnded;
      if (!timedOut && !this.finished) {
        this.providerHangupOutcome = "accepted";
      }
    } catch (error) {
      if (!timedOut) {
        this.providerHangupOutcome = "failed";
        this.hangupState = "hangup_failed";
        this.logHangup("live.provider_hangup.failed", { reason, source: this.hangupSource ?? "provider", ...(safeProviderCode(error) ? { errorCode: safeProviderCode(error) } : {}) });
        this.logHangup("live.hangup_failed", { reason, source: this.hangupSource ?? "provider" });
        this.requestSessionCloseRecovery(reason);
      }
    }
  }

  private requestSessionCloseRecovery(reason: LiveCallEndReason): void {
    if (this.finished || this.hangupRecoveryTimer) return;
    this.logHangup("live.session_close.recovery_requested", { reason, outcomeIsSipDisconnect: false });
    try {
      this.endSession();
    } catch {
      this.logHangup("live.session_close.recovery_failed", { reason });
    }
    this.hangupRecoveryTimer = setTimeout(() => {
      if (this.finished) return;
      this.logHangup("live.hangup_failed", { reason, reasonCode: "session_close_not_confirmed" });
      this.finish("hangup_recovery_timeout", undefined, false);
    }, HANGUP_RECOVERY_TIMEOUT_MS);
  }

  private finish(closeReason?: string, billedSeconds?: number, sessionClosed = false): void {
    if (this.finished) return;
    if (!sessionClosed && this.hangupState === "active" && !this.options.providerMayHaveTransfer?.()) {
      this.hangupSource = "provider";
      void this.requestProviderHangup("connection_lost");
    }
    if (sessionClosed) {
      if (closeReason === "close_requested" && this.hangupState === "hangup_requested" && this.providerHangupOutcome === "unconfirmed") {
        // The terminal Live event raced the HTTP response. It confirms closure;
        // the Worker still records the endpoint response independently.
        this.providerHangupOutcome = "accepted";
      }
      this.hangupState = "closed";
    } else if (this.hangupState !== "hangup_failed") {
      if (this.providerHangupOutcome === "accepted") this.providerHangupOutcome = "unconfirmed";
      this.hangupState = "hangup_failed";
    }
    this.finished = true;
    clearTimeout(this.hangupConfirmationTimer);
    clearTimeout(this.hangupRecoveryTimer);
    this.clearTranscriptWaiters();
    clearTimeout(this.greetingRetryTimer);
    clearTimeout(this.silenceTimer);
    clearTimeout(this.durationTimer);
    clearTimeout(this.finalAudioIdleTimer);
    clearTimeout(this.finalAudioMaxTimer);
    this.clearFinalQuestionTimeout();
    clearTimeout(this.callerIntentTimer);
    clearTimeout(this.callerFarewellFallbackTimer);
    clearTimeout(this.goodbyeSilenceTimer);
    clearTimeout(this.bookingClaimTimer);
    this.clearOutputEvidenceTimers();
    if (this.unsavedBookingClaim) void this.reportUnsavedBooking();
    this.abort.abort();
    this.socket?.close({ code: 1000, reason: "session finished" });
    this.emitTurnUpdates();
    this.emitFinishedTurns(true);
    let latency: LiveCallLatency | undefined;
    this.measure(() => { latency = this.latency.summarize(); });
    const providerCallDisconnected = this.options.channel === "voice" && sessionClosed && (
      closeReason === "remote_hangup" || (closeReason === "close_requested" && this.providerHangupOutcome === "accepted")
    );
    if (providerCallDisconnected) this.logHangup("live.provider_call.disconnected", { closeReason, source: this.hangupSource ?? "provider" });
    if (sessionClosed && closeReason === "close_requested" && this.providerHangupOutcome === "accepted") {
      this.logHangup("live.hangup_succeeded", { source: this.hangupSource ?? "provider", closeReason });
    }
    this.options.onClose?.({
      sessionId: this.options.sessionId,
      ...(this.options.callId ? { callId: this.options.callId } : {}),
      hangupState: this.hangupState,
      ...(this.hangupSource ? { hangupSource: this.hangupSource } : {}),
      providerHangupOutcome: this.providerHangupOutcome,
      sessionConfirmedClosed: sessionClosed,
      providerCallDisconnected,
      durationMs: Date.now() - this.startedAt,
      delegations: this.delegations,
      ...(billedSeconds !== undefined ? { billedSeconds } : {}),
      ...(closeReason ? { closeReason } : {}),
      ...(latency ? { latency } : {}),
    });
  }
}
