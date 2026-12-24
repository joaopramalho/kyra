const WRITE_RETRY_DELAYS_MS = [250, 1_000, 3_000];

/** Nothing else saves these writes, so a database blip must not lose them. Each one is safe to repeat. */
export async function withRetry<T>(write: () => Promise<T>): Promise<T> {
  for (const delay of WRITE_RETRY_DELAYS_MS) {
    try {
      return await write();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return await write();
}

const STARTUP_MAX_DELAY_MS = 30_000;
const STARTUP_GIVE_UP_MS = 10 * 60_000;

/**
 * Waits out a database or storage outage while the worker starts. Exiting at
 * once would use up the platform's few restarts and leave the worker down.
 */
export async function untilAvailable<T>(what: string, check: () => Promise<T>, options: { giveUpAfterMs?: number; firstDelayMs?: number } = {}): Promise<T> {
  const deadline = Date.now() + (options.giveUpAfterMs ?? STARTUP_GIVE_UP_MS);
  for (let delay = options.firstDelayMs ?? 1_000; ; delay = Math.min(STARTUP_MAX_DELAY_MS, delay * 2)) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() + delay > deadline) throw error;
      console.warn(`${what} isn't available yet; trying again.`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
