import { describe, expect, it, vi } from "vitest";
import { untilAvailable } from "./withRetry";

describe("untilAvailable", () => {
  it("waits out an outage, and gives up when it lasts", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const check = vi.fn().mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down")).mockResolvedValue("up");
    await expect(untilAvailable("The database", check, { firstDelayMs: 1 })).resolves.toBe("up");
    expect(check).toHaveBeenCalledTimes(3);
    await expect(untilAvailable("The database", async () => { throw new Error("still down"); }, { firstDelayMs: 1, giveUpAfterMs: 10 })).rejects.toThrow("still down");
  });
});
