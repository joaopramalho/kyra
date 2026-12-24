import { describe, expect, it, vi } from "vitest";

import { withLockRetry } from "./lock-retry";

const lockTimeout = () => Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }) });

describe("withLockRetry", () => {
  it("tries again after a lock timeout and lets traffic through in between", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn().mockRejectedValueOnce(lockTimeout()).mockRejectedValueOnce(lockTimeout()).mockResolvedValue("done");
    const sleep = vi.fn().mockResolvedValue(undefined);
    await expect(withLockRetry("Migration x.sql", run, { sleep })).resolves.toBe("done");
    expect(run).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[500], [1000]]);
  });

  it("names the migration when the lock never comes free", async () => {
    const run = vi.fn().mockImplementation(async () => { throw lockTimeout(); });
    await expect(withLockRetry("Migration x.sql", run, { attempts: 3, sleep: async () => undefined })).rejects.toThrow(/^Migration x\.sql could not lock its table after 3 attempts/);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("does not repeat a statement that failed for another reason", async () => {
    const run = vi.fn().mockRejectedValue(Object.assign(new Error("syntax error"), { code: "42601" }));
    await expect(withLockRetry("Migration x.sql", run)).rejects.toThrow("syntax error");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
