import { enqueueLiveRecording, loadUnsavedLiveRecording, persistCallRecording, type BinaryStorageProvider, type DomainContext, type LiveRecordingRequest } from "@lobbystack/domain";
import OpenAI from "openai";

export type LiveRecordingSource = { download(sessionId: string): Promise<Uint8Array> };

// OpenAI finalizes the recording shortly after the session closes. Try quickly
// for a minute, then keep trying for about two hours.
const RETRY_DELAYS_MS = [5_000, 10_000, 15_000, 30_000, 60_000, 300_000, 900_000, 1_800_000, 3_600_000];

export function createLiveRecordingSource(apiKey = process.env.OPENAI_API_KEY): LiveRecordingSource | undefined {
  if (!apiKey) return undefined;
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  return { download: async (sessionId) => new Uint8Array(await (await client.live.sessions.downloadRecording(sessionId)).arrayBuffer()) };
}

/** Copies OpenAI's stereo recording into our storage, where it follows the plan's retention. */
export async function saveLiveRecording(domain: DomainContext, input: { source: LiveRecordingSource; storage: BinaryStorageProvider }, request: LiveRecordingRequest): Promise<"saved" | "waiting" | "skipped"> {
  const call = { businessId: request.businessId, callId: request.callId };
  const recording = await loadUnsavedLiveRecording(domain, call);
  if (!recording) return "skipped";
  try {
    const body = await input.source.download(recording.sessionId);
    await persistCallRecording(domain, { ...call, durationMs: request.durationMs, contentType: "audio/wav", body }, input.storage);
    return "saved";
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;
    // 404 and 409 mean it isn't ready yet. Rate limits, outages and storage
    // errors pass too; any other refusal from OpenAI won't.
    const refused = status !== undefined && status < 500 && ![404, 408, 409, 429].includes(status);
    const delayMs = RETRY_DELAYS_MS[request.attempt];
    if (!refused && delayMs !== undefined) {
      await enqueueLiveRecording(domain, { ...request, attempt: request.attempt + 1, delayMs });
      return "waiting";
    }
    console.warn(JSON.stringify({ event: "live.recording.unavailable", ...call, attempt: request.attempt, status, reason: refused ? "refused" : status === 404 || status === 409 ? "not_ready" : "failed" }));
    // An outage that outlasted every attempt is a failed job someone should see.
    if (!refused && status !== 404 && status !== 409) throw error;
    return "skipped";
  }
}
