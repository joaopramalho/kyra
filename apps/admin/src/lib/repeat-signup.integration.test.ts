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

  it("keeps the password of the browser that enters the code, whoever signed up first or last", async () => {
    const { POST } = await import("../../app/api/auth/[...all]/route");
    const { getAuth } = await import("./auth");
    let visitor = 1;
    const send = async (path: string, body: object, cookie = "") => await POST(new Request(`http://localhost:3000/api/auth/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-real-ip": `198.51.100.${visitor++}`, cookie } }));
    const signUp = async (password: string) => {
      const response = await send("sign-up/email", { email, password, name: "Dana" });
      expect(response.status).toBe(200);
      return response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    };
    const signIn = async (password: string) => (await send("sign-in/email", { email, password })).status;
    await signUp("Earlier-Stranger-1");
    const owner = await signUp("Mailbox-Owner-2");
    const later = await signUp("Later-Stranger-3");
    expect((await send("email-otp/verify-email", { email, otp: "000000" }, later)).status).not.toBe(200);
    const otp = await getAuth().api.createVerificationOTP({ body: { email, type: "email-verification" } });
    const [user] = await admin.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    const { internalAdapter } = await getAuth().$context;
    const earlier = await internalAdapter.createSession(user!.id);
    const problems = vi.spyOn(console, "error");
    expect((await send("email-otp/verify-email", { email, otp }, owner)).status).toBe(200);
    expect(problems).not.toHaveBeenCalled();
    expect(await internalAdapter.findSession(earlier.token)).toBeNull();
    expect(await signIn("Mailbox-Owner-2")).toBe(200);
    expect(await signIn("Earlier-Stranger-1")).toBe(401);
    expect(await signIn("Later-Stranger-3")).toBe(401);
    // Once verified, neither a sign-up nor an old cookie changes anything.
    await signUp("Too-Late-4");
    await send("email-otp/verify-email", { email, otp }, later);
    expect(await signIn("Mailbox-Owner-2")).toBe(200);
    expect(await signIn("Too-Late-4")).toBe(401);
  });
});
