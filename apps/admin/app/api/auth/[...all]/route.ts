import { toNextJsHandler } from "better-auth/next-js";

import { getAuth, isUnverifiedEmail, setPasswordAfterVerification } from "@/lib/auth";
import { withOAuthClientCors, oauthClientPreflight } from "@/lib/oauth-cors";
import { hashReplacementPassword } from "@/lib/password";
import { attachSignUpPassword, attachVerificationFlow, readSignUpPassword } from "@/lib/verification-flow";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return await toNextJsHandler(getAuth()).GET(request);
}

export async function POST(request: Request) {
  const path = new URL(request.url).pathname;
  const signup = path === "/api/auth/sign-up/email";
  const verify = path === "/api/auth/email-otp/verify-email";
  const body = signup || verify ? await request.clone().json().catch(() => null) as { email?: unknown; password?: unknown } | null : null;
  const email = typeof body?.email === "string" ? body.email : undefined;
  const chosen = verify && email ? readSignUpPassword(request, email) : undefined;
  const pending = Boolean(chosen && await isUnverifiedEmail(email!));
  const response = await toNextJsHandler(getAuth()).POST(request);
  // The signup hook validates Turnstile before Better Auth accepts the request.
  // Generic duplicate-signup success receives the same proof as a new account.
  if (signup && response.ok && email) {
    attachVerificationFlow(response, email);
    if (typeof body?.password === "string") attachSignUpPassword(response, email, await hashReplacementPassword(body.password));
  }
  if (pending && response.ok) {
    // The email is verified either way. If this fails, the person can still reset the password.
    await setPasswordAfterVerification(email!, chosen!).catch((error: unknown) => console.error("sign-up password could not be saved", error instanceof Error ? error.name : typeof error));
  }
  return withOAuthClientCors(request, response);
}

export function OPTIONS(request: Request) {
  return oauthClientPreflight(request);
}
