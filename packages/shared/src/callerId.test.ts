import { expect, it } from "vitest";
import { visibleCallerNumber } from "./callerId";

it("keeps real numbers and drops every hidden one", () => {
  expect(visibleCallerNumber("+14155550100")).toBe("+14155550100");
  for (const hidden of [undefined, "", "unknown", "web", "anonymous", "+266696687", "+7378742833", "+17378742833", "+2562533", "+8656696", "+86282452253"]) {
    expect(visibleCallerNumber(hidden), String(hidden)).toBeUndefined();
  }
});
