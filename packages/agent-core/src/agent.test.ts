import { demoSnapshot } from "@lobbystack/shared";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

vi.mock("@lobbystack/domain", () => ({}));

import { createReceptionistAgent } from "./agent";

describe("createReceptionistAgent", () => {
  it("still answers when every step was spent on tools", async () => {
    const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async ({ toolChoice }) => {
        calls += 1;
        return toolChoice?.type === "none"
          ? { content: [{ type: "text" as const, text: "We open at 9." }], finishReason: { unified: "stop" as const, raw: "stop" }, usage, warnings: [] }
          : { content: [{ type: "tool-call" as const, toolCallId: `call_${calls}`, toolName: "getBusinessHours", input: "{}" }], finishReason: { unified: "tool-calls" as const, raw: "tool_calls" }, usage, warnings: [] };
      },
    });
    const agent = createReceptionistAgent({ model, context: { domain: {} as never, snapshot: demoSnapshot, channel: "voice" } });
    await expect(agent.generate({ prompt: "When do you open?" })).resolves.toMatchObject({ text: "We open at 9." });
    expect(calls).toBe(5);
  });
});
