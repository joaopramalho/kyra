import type { OperationalIncidentInput } from "@lobbystack/domain";

/**
 * Nothing is broken, the job is only early: a price Twilio hasn't published
 * yet, or a delivery another run is still sending. Retried, never an outage.
 */
export class RetryLaterError extends Error {
  override name = "RetryLaterError";
}

type Provider = "google_calendar" | "polar" | "email" | "twilio" | "openai";
export type ProviderFailure = "provider_auth_failure" | "provider_outage";

export function providerForJobType(type: string): Provider | null {
  if (type.startsWith("calendar.")) return "google_calendar";
  if (type.startsWith("billing.")) return "polar";
  if (type.startsWith("email.")) return "email";
  if (type === "sms.assistantReply") return "openai";
  if (type === "call.syncPrice" || type === "assistant.emergencyPage" || type.startsWith("sms.")) return "twilio";
  return null;
}

function property(error: object, key: string): unknown {
  return key in error ? (error as Record<string, unknown>)[key] : undefined;
}

/** The error itself plus what it wraps: fetch keeps the socket error in `cause`, the AI SDK keeps the last try in `lastError`. */
function errorChain(error: unknown): object[] {
  const chain: object[] = [];
  let current = error;
  while (current && typeof current === "object" && chain.length < 5) {
    chain.push(current);
    current = property(current, "lastError") ?? property(current, "cause");
  }
  return chain;
}

function httpStatus(error: object): number | undefined {
  for (const key of ["statusCode", "status"]) {
    const value = Number(property(error, key));
    if (Number.isInteger(value) && value >= 100 && value <= 599) return value;
  }
  // Our fetch adapters report the response only in their message.
  const reported = /\b(?:with|with status) (\d{3})\.$/.exec(String(property(error, "message") ?? ""));
  return reported ? Number(reported[1]) : undefined;
}

const MAIL_NETWORK_CODES = new Set(["EMAIL_NETWORK_ERROR", "ECONNECTION", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ESOCKET", "EDNS"]);

// PostgreSQL and Redis raise the same socket codes, so a bare code only counts
// when an HTTP client raised it, or for the mail library, which has no wrapper.
function isNetworkFailure(provider: Provider, error: object): boolean {
  const name = String(property(error, "name") ?? "");
  const message = String(property(error, "message") ?? "");
  if (name === "TimeoutError" || name === "AbortError" || name === "AxiosError") return true;
  if (name === "TypeError" && message === "fetch failed") return true;
  if (name === "AI_APICallError") return httpStatus(error) === undefined;
  if (name === "GoogleOAuthRefreshError") return property(error, "reconnectRequired") === false;
  return provider === "email" && MAIL_NETWORK_CODES.has(String(property(error, "code") ?? ""));
}

/** Blames the provider only on its own evidence: a refused credential, a 429 or 5xx, or a network failure. */
export function classifyProviderFailure(provider: Provider, error: unknown): ProviderFailure | null {
  if (error instanceof RetryLaterError) return null;
  for (const item of errorChain(error)) {
    const status = httpStatus(item);
    if (status === 401 || status === 403 || (provider === "twilio" && String(property(item, "code") ?? "") === "20003")) {
      // Google rejects one client's own login; the calendar alerts cover that.
      return provider === "google_calendar" ? null : "provider_auth_failure";
    }
    if (status === 429 || (status !== undefined && status >= 500)) return "provider_outage";
    if (status !== undefined) return null;
    if (isNetworkFailure(provider, item)) return "provider_outage";
  }
  return null;
}

/** The provider answered and said no, for example to an invalid number or an opted-out person. Asking again can't help. */
export function isFinalRefusal(error: unknown): boolean {
  const status = errorChain(error).map(httpStatus).find((value) => value !== undefined);
  return status !== undefined && status >= 400 && status < 500 && ![401, 403, 408, 409, 425, 429].includes(status);
}

const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
const CONNECTION_LOST = new Set(["ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EPIPE"]);

/** The provider may have the request but never answered. A text has no idempotency key, so sending it again could repeat it. */
export function mayHaveBeenAccepted(error: unknown): boolean {
  const chain = errorChain(error);
  const code = (item: object) => String(property(item, "code") ?? "");
  if (chain.some((item) => httpStatus(item) !== undefined || NEVER_CONNECTED.has(code(item)))) return false;
  return chain.some((item) => isNetworkFailure("twilio", item) || CONNECTION_LOST.has(code(item)));
}

/** Jobs that retry for hours are reported here, long before their last try. */
const EARLY_REPORT_ATTEMPT = 5;

export type FailedJob = {
  id?: string | undefined;
  attemptsMade: number;
  /** Set by BullMQ when the job won't run again, including stalls and unrecoverable errors. */
  finishedOn?: number | undefined | null;
  queueName: string;
  type: string;
  businessId?: string | null | undefined;
};

export function incidentsForFailedJob(job: FailedJob, error: unknown): OperationalIncidentInput[] {
  const finished = Boolean(job.finishedOn);
  const report = finished || (job.attemptsMade === EARLY_REPORT_ATTEMPT && !(error instanceof RetryLaterError));
  const business = job.businessId ? { businessId: job.businessId } : {};
  const incidents: OperationalIncidentInput[] = [];
  if (report) incidents.push({
    ...business,
    service: `bullmq:${job.queueName}`, provider: "background_queue",
    severity: "error", category: `job_failed:${job.type}`,
    description: finished
      ? `Background job ${job.type} failed after its configured attempts.`
      : `Background job ${job.type} failed ${job.attemptsMade} times and is still being retried.`,
    ...(job.id ? { correlationId: job.id } : {}),
  });
  const provider = providerForJobType(job.type);
  const category = provider ? classifyProviderFailure(provider, error) : null;
  if (provider && category && (report || category === "provider_auth_failure")) incidents.push({
    ...business,
    service: `provider:${provider}`, provider, severity: "critical", category,
    description: category === "provider_auth_failure"
      ? `${provider} rejected a configured credential or authorization.`
      : `${provider} failed a background operation after configured retries.`,
    fingerprintKey: provider,
  });
  return incidents;
}
