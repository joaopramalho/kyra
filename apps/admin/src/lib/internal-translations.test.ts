import { describe, expect, it } from "vitest";
import { translateInternal } from "./internal-translations";

describe("internal translations", () => {
  it("renders French copy and interpolates data", () => {
    expect(translateInternal("fr", "overview.incidents.tenant", { id: "a1b2c3d4" })).toBe("Client a1b2c3d4");
  });

  it("keeps unknown keys visible", () => {
    expect(translateInternal("fr", "overview.metrics.total")).toBe("Clients gérés");
    expect(translateInternal("fr", "missing.key")).toBe("missing.key");
  });
});
