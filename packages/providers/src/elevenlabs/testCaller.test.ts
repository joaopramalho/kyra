import { describe, expect, it, vi } from "vitest";

import { ElevenLabsTestCaller, TEST_CALLER_AGENT_NAME } from "./testCaller";

const input = { toNumber: "+17865550100", scenario: "Say hi.", language: "es" as const, maxSeconds: 240 };
function caller(answers: Record<string, () => Response>) {
  const fetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    return (answers[path] ?? (() => new Response("", { status: 404 })))();
  });
  return { fetch, client: new ElevenLabsTestCaller({ apiKey: "key", fetch: fetch as typeof globalThis.fetch }) };
}
const agents = () => Response.json({ agents: [{ agent_id: "other", name: `${TEST_CALLER_AGENT_NAME} copy` }, { agent_id: "agent_1", name: TEST_CALLER_AGENT_NAME }] });

describe("ElevenLabsTestCaller", () => {
  it("phones from a number other than the one being tested", async () => {
    const { client, fetch } = caller({
      "/v1/convai/agents": agents,
      "/v1/convai/phone-numbers": () => Response.json([{ phone_number: input.toNumber, phone_number_id: "same", provider: "twilio" }, { phone_number: "+18885550100", phone_number_id: "num_2", provider: "twilio", supports_outbound: true }]),
      "/v1/convai/twilio/outbound-call": () => Response.json({ success: true, message: "ok", conversation_id: "conv_1", callSid: "CA1" }),
    });
    expect(await client.placeCall(input)).toEqual({ conversationId: "conv_1", callerNumber: "+18885550100" });
    const [, init] = fetch.mock.calls.find(([url]) => String(url).endsWith("/outbound-call"))!;
    expect(new Headers(init!.headers).get("xi-api-key")).toBe("key");
    expect(JSON.parse(String(init!.body))).toEqual({
      agent_id: "agent_1", agent_phone_number_id: "num_2", to_number: input.toNumber,
      conversation_initiation_client_data: {
        dynamic_variables: { scenario: "Say hi.", language_name: "Spanish" },
        conversation_config_override: { agent: { language: "es" }, conversation: { max_duration_seconds: 240 } },
      },
    });
  });

  it.each([
    ["no_phone_number", true, { "/v1/convai/agents": agents, "/v1/convai/phone-numbers": () => Response.json([]) }],
    ["no_caller_agent", true, { "/v1/convai/agents": () => Response.json({ agents: [] }), "/v1/convai/phone-numbers": () => Response.json([]) }],
    ["invalid_key", true, { "/v1/convai/agents": () => new Response("{}", { status: 401 }), "/v1/convai/phone-numbers": () => new Response("{}", { status: 401 }) }],
    ["quota_exceeded", true, { "/v1/convai/agents": () => new Response('{"detail":{"status":"quota_exceeded"}}', { status: 401 }), "/v1/convai/phone-numbers": () => new Response("quota_exceeded", { status: 401 }) }],
    ["unavailable", false, { "/v1/convai/agents": () => new Response("", { status: 503 }), "/v1/convai/phone-numbers": () => new Response("", { status: 503 }) }],
  ])("reports %s", async (code, stopsRun, answers) => {
    await expect(caller(answers as Record<string, () => Response>).client.placeCall(input)).rejects.toMatchObject({ code, stopsRun });
  });

  it("reads a finished call with the simulated customer as the caller", async () => {
    const { client } = caller({ "/v1/convai/conversations/conv_1": () => Response.json({ status: "done", metadata: { call_duration_secs: 61, cost: 420, termination_reason: "end" }, transcript: [{ role: "user", message: "Hello, Sunny Air.", time_in_call_secs: 1 }, { role: "agent", message: null, time_in_call_secs: 2 }, { role: "agent", message: "Hi!", time_in_call_secs: 3 }] }) });
    expect(await client.readCall("conv_1")).toEqual({ state: "done", durationSeconds: 61, credits: 420, endedBecause: "end", transcript: [{ speaker: "receptionist", text: "Hello, Sunny Air.", at: 1 }, { speaker: "caller", text: "Hi!", at: 3 }] });
    const processing = caller({ "/v1/convai/conversations/conv_1": () => Response.json({ status: "processing", transcript: [] }) });
    expect(await processing.client.readCall("conv_1")).toEqual({ state: "pending" });
  });
});
