import { describe, expect, it } from "vitest";

import { toCsv } from "./csv";

describe("toCsv", () => {
  it("quotes separators, quotes and line breaks", () => {
    expect(toCsv([["Name", "Notes"], ["Diaz, Ana", 'Says "call\nafter 5"'], [null, 3]])).toBe('\uFEFFName,Notes\r\n"Diaz, Ana","Says ""call\nafter 5"""\r\n,3\r\n');
  });

  it("keeps a caller's text from running as a formula", () => {
    expect(toCsv([["=HYPERLINK(1)", "+1 305", "-2", "@a", -2]])).toBe("\uFEFF'=HYPERLINK(1),'+1 305,'-2,'@a,-2\r\n");
  });
});
