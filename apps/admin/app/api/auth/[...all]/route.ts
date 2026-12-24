import { toNextJsHandler } from "better-auth/next-js";

import { getAuth, signUpPassword } from "@/lib/auth";
import { withOAuthClientCors, oauthClientPreflight } from "@/lib/oauth-cors";
import { attachVerificationFlow } from "@/lib/verification-flow";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return await toNextJsHandler(getAuth()).GET(request);
}

export async function POST(request: Request) {
  const signup = new URL(request.url).pathname === "/api/auth/sign-up/email";
  const body = signup ? await request.clone().json().catch(() => null) as { email?: unknown; password?: unknown } | null : null;
  const handle = async () => await toNextJsHandler(getAuth()).POST(request);
  const response = typeof body?.password === "string" ? await signUpPassword.run(body.password, handle) : await handle();
  // The signup hook validates Turnstile before Better Auth accepts the request.
  // Generic duplicate-signup success receives the same proof as a new account.
  if (signup && response.ok && typeof body?.email === "string") attachVerificationFlow(response, body.email);
  return withOAuthClientCors(request, response);
}

export function OPTIONS(request: Request) {
  return oauthClientPreflight(request);
}
