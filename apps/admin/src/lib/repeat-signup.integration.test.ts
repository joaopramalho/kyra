import type * as EmailVerificationPolicyModule from "./email-verification-policy";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabaseClient, outboxMessages, users } from "@lobbystack/db";

const allowed = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("./turnstile", () => ({ verifyTurnstileForSignUp: async () => undefined }));
vi.mock("./email-verification-policy", async (original) => ({ ...await original<typeof EmailVerificationPolicyModule>(), assertEmailVerificationSendAllowed: allowed }));

const url = process.env.LOBBYSTACK_AUTH_TEST_DATABASE_URL;
if (url && (!["localhost", "127.0.0.1"].includes(new URL(url).hostname) || !/test/i.test(new URL(url).pathname))) throw new Error("Use a dedicated local test database.");

const email = `${randomUUID()}@example.invalid`;
let admin: ReturnType<typeof createDatabaseClient>;

describe.skipIf(!url)("signing up again before verifying the email", () => {
  beforeAll(() => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("TRUSTED_CLIENT_IP_HEADER", "x-real-ip");
    vi.stubEnv("REQUIRE_EMAIL_VERIFICATION", "true");
    vi.stubEnv("BETTER_AUTH_SECRET", "test-only-not-a-real-secret");
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    admin = createDatabaseClient("lobbystack_migrator", { DATABASE_URL: url! });
  });
  afterAll(async () => {
    const [user] = await admin.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (user) {
      await admin.db.delete(outboxMessages).where(eq(outboxMessages.aggregateId, user.id));
      await admin.db.delete(users).where(eq(users.id, user.id));
    }
    await admin.pool.end();
    const { getAuthDatabase } = await import("./auth");
    await getAuthDatabase().pool.end();
    vi.unstubAllEnvs();
  });

  it("signs in with the password of the newest sign-up that sent a code, and never changes a verified account's", async () => {
    const { POST } = await import("../../app/api/auth/[...all]/route");
    let visitor = 1;
    const post = async (path: string, body: object) => (await POST(new Request(`http://localhost:3000/api/auth/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-real-ip": `198.51.100.${visitor++}` } }))).status;
    const signUp = async (password: string) => await post("sign-up/email", { email, password, name: "Dana" });
    const signIn = async (password: string) => await post("sign-in/email", { email, password });
    expect(await signUp("First-Password-1")).toBe(200);
    expect(await signUp("Second-Password-2")).toBe(200);
    // Too soon for another code, so this password doesn't count either.
    const { EmailVerificationRateLimitError } = await import("./email-verification-policy");
    allowed.mockRejectedValueOnce(new EmailVerificationRateLimitError());
    expect(await signUp("Third-Password-3")).toBe(200);
    await admin.db.update(users).set({ emailVerified: true }).where(eq(users.email, email));
    expect(await signIn("First-Password-1")).toBe(401);
    expect(await signIn("Third-Password-3")).toBe(401);
    expect(await signIn("Second-Password-2")).toBe(200);
    expect(await signUp("Fourth-Password-4")).toBe(200);
    expect(await signIn("Second-Password-2")).toBe(200);
    expect(await signIn("Fourth-Password-4")).toBe(401);
  });
});
