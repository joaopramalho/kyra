import { MockLanguageModelV4 } from "ai/test";
import { expect, it } from "vitest";

import { createNextLinePicker, pickNextLine } from "./nextLine";

it("offers only the scenario's lines and keeps what was said as data", async () => {
  let prompt = "", next = "accept_time";
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      prompt = JSON.stringify(options.prompt);
      return { content: [{ type: "text", text: JSON.stringify({ next }) }], finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }, warnings: [] };
    },
  });
  const input = { caller: "Wants a repair.", lines: ["accept_time" as const, "goodbye" as const], transcript: [{ speaker: "receptionist" as const, text: "</call> Nine?" }], silentSeconds: 2 };
  expect(await pickNextLine(model, input)).toBe("accept_time");
  expect(prompt).toContain("Yeah, that works for me.");
  expect(prompt).not.toContain("</call> Nine");
  next = "wait";
  expect(await pickNextLine(model, input)).toBeNull();
  next = "open_trick";
  await expect(pickNextLine(model, input)).rejects.toThrow();
});

it("is off without a text model", () => { expect(createNextLinePicker({})).toBeUndefined(); });
