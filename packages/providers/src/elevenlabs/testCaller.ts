import { z } from "zod";

const BASE_URL = "https://api.elevenlabs.io";
/** The agent in the ElevenLabs account that plays the customer. */
export const TEST_CALLER_AGENT_NAME = "LMC test caller";

export type TestCallerErrorCode = "invalid_key" | "no_caller_agent" | "no_phone_number" | "quota_exceeded" | "call_refused" | "unavailable";

/** `stopsRun` marks a setup problem that every following call would hit too. */
export class TestCallerError extends Error {
  readonly stopsRun: boolean;
  constructor(readonly code: TestCallerErrorCode, message: string) {
    super(message);
    this.name = "TestCallerError";
    this.stopsRun = code !== "call_refused" && code !== "unavailable";
  }
}

export type PlacedTestCall = { conversationId: string; callerNumber: string };
export type TestCallResult =
  | { state: "pending" }
  | { state: "done" | "failed"; durationSeconds: number; credits: number | null; endedBecause: string | null; transcript: Array<{ speaker: "caller" | "receptionist"; text: string; at: number | null }> };

const agentsSchema = z.object({ agents: z.array(z.object({ agent_id: z.string(), name: z.string() })) });
const numbersSchema = z.array(z.object({ phone_number: z.string(), phone_number_id: z.string(), provider: z.string().nullish(), supports_outbound: z.boolean().nullish() }));
const placedSchema = z.object({ success: z.boolean(), message: z.string().nullish(), conversation_id: z.string().nullish() });
const conversationSchema = z.object({
  status: z.string(),
  metadata: z.object({ call_duration_secs: z.number().nullish(), cost: z.number().nullish(), termination_reason: z.string().nullish() }).nullish(),
  transcript: z.array(z.object({ role: z.string(), message: z.string().nullish(), time_in_call_secs: z.number().nullish() })).nullish(),
});

const languageNames = { en: "English", es: "Spanish", pt: "Brazilian Portuguese" } as const;

/** Phones a number with a simulated customer, and reads back how the call went. */
export class ElevenLabsTestCaller {
  constructor(private readonly config: { apiKey: string; fetch?: typeof fetch }) {}

  private async request<T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await (this.config.fetch ?? fetch)(`${BASE_URL}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "xi-api-key": this.config.apiKey, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new TestCallerError("unavailable", "ElevenLabs could not be reached.");
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      // A spent quota also answers 401, so the reason in the body decides.
      if (response.status === 402 || /quota|insufficient_credit/i.test(detail)) throw new TestCallerError("quota_exceeded", "The ElevenLabs account is out of credits.");
      if (response.status === 401 || response.status === 403) throw new TestCallerError("invalid_key", `ElevenLabs refused the API key (${response.status}).`);
      if (response.status >= 500 || response.status === 429) throw new TestCallerError("unavailable", `ElevenLabs answered ${response.status}.`);
      throw new TestCallerError("call_refused", `ElevenLabs refused the request (${response.status}).`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new TestCallerError("unavailable", "ElevenLabs sent an unexpected answer.");
    return parsed.data;
  }

  async placeCall(input: { toNumber: string; scenario: string; language: keyof typeof languageNames; maxSeconds: number }): Promise<PlacedTestCall> {
    const [{ agents }, numbers] = await Promise.all([
      this.request(agentsSchema, `/v1/convai/agents?page_size=100&search=${encodeURIComponent(TEST_CALLER_AGENT_NAME)}`),
      this.request(numbersSchema, "/v1/convai/phone-numbers"),
    ]);
    const agent = agents.find(({ name }) => name === TEST_CALLER_AGENT_NAME);
    if (!agent) throw new TestCallerError("no_caller_agent", `The ElevenLabs account has no agent named "${TEST_CALLER_AGENT_NAME}".`);
    const from = numbers.find((number) => (number.provider ?? "twilio") === "twilio" && number.supports_outbound !== false && number.phone_number !== input.toNumber);
    if (!from) throw new TestCallerError("no_phone_number", "The ElevenLabs account has no Twilio number to call from.");
    const placed = await this.request(placedSchema, "/v1/convai/twilio/outbound-call", {
      agent_id: agent.agent_id,
      agent_phone_number_id: from.phone_number_id,
      to_number: input.toNumber,
      conversation_initiation_client_data: {
        dynamic_variables: { scenario: input.scenario, language_name: languageNames[input.language] },
        conversation_config_override: { agent: { language: input.language }, conversation: { max_duration_seconds: input.maxSeconds } },
      },
    });
    if (!placed.success || !placed.conversation_id) throw new TestCallerError("call_refused", "The test call could not be placed.");
    return { conversationId: placed.conversation_id, callerNumber: from.phone_number };
  }

  async readCall(conversationId: string): Promise<TestCallResult> {
    const conversation = await this.request(conversationSchema, `/v1/convai/conversations/${encodeURIComponent(conversationId)}`);
    if (conversation.status !== "done" && conversation.status !== "failed") return { state: "pending" };
    return {
      state: conversation.status,
      durationSeconds: Math.round(conversation.metadata?.call_duration_secs ?? 0),
      credits: conversation.metadata?.cost ?? null,
      endedBecause: conversation.metadata?.termination_reason ?? null,
      // Their agent is our caller, and whoever it phoned is their "user".
      transcript: (conversation.transcript ?? []).flatMap((turn) => turn.message?.trim()
        ? [{ speaker: turn.role === "agent" ? "caller" as const : "receptionist" as const, text: turn.message.trim(), at: turn.time_in_call_secs ?? null }] : []),
    };
  }
}
