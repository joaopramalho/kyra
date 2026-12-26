export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "include",
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { error?: string; code?: string } | null;
    const error = new Error(payload?.error ?? "Request failed.") as Error & { code?: string; status?: number };
    // The account was suspended while a dashboard page was open.
    if (payload?.code === "account_suspended") window.location.assign("/payment-required");
    if (payload?.code) error.code = payload.code;
    error.status = response.status;
    throw error;
  }

  return await response.json() as T;
}

export function isTenantCapabilityDisabled(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "tenant_capability_disabled";
}

export function requestStatus(error: unknown): number | undefined {
  return typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;
}

export function isTerminalReadError(error: unknown): boolean {
  const status = requestStatus(error);
  return isTenantCapabilityDisabled(error) || (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429);
}

/**
 * What to tell someone when a change didn't save. The server explains a rejected value in English,
 * which helps an English reader; outages and other languages get the page's own translated line.
 */
export function saveErrorMessage(error: unknown, fallback: string, language: string): string {
  const status = requestStatus(error);
  const explained = status !== undefined && [400, 402, 409, 413, 422, 429].includes(status);
  return explained && language.startsWith("en") && error instanceof Error && error.message ? error.message : fallback;
}
