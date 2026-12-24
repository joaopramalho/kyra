const LOCK_NOT_AVAILABLE = "55P03";

function errorCode(error: unknown): unknown {
  // Drizzle wraps the driver error in `cause`.
  for (let current = error; typeof current === "object" && current !== null; current = (current as { cause?: unknown }).cause) {
    if ("code" in current && current.code) return current.code;
  }
  return undefined;
}

/**
 * While a DDL statement waits for its lock, every later query on that table
 * queues behind it. Giving up quickly and trying again lets live traffic through
 * between attempts.
 */
export async function withLockRetry<T>(
  label: string,
  run: () => Promise<T>,
  options: { attempts?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const attempts = options.attempts ?? 25;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (errorCode(error) !== LOCK_NOT_AVAILABLE) throw error;
      if (attempt >= attempts) {
        throw new Error(`${label} could not lock its table after ${attempts} attempts because other sessions kept it busy. Running the migration again is safe.`, { cause: error });
      }
      console.warn(`${label} is waiting for a table lock (attempt ${attempt} of ${attempts}).`);
      await sleep(Math.min(5_000, 500 * attempt));
    }
  }
}
