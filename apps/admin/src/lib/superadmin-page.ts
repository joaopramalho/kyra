import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { buildAuthPathWithReturnTo } from "./auth-return-to";
import { localeFromRequestHeaders, PATHNAME_HEADER } from "./locale-request";
import { requireSuperAdminEnrollmentSession, requireSuperAdminSession, SuperAdminAccessError, type SuperAdminSession } from "./superadmin";

/**
 * The session for an operator page, or a redirect to where one can be had.
 * A layout and its page render at the same time, so each has to check: if only
 * the layout redirected, an expired session would show the page's error instead.
 */
export async function requireSuperAdminPageSession(): Promise<SuperAdminSession> {
  const requestHeaders = new Headers(await headers());
  try {
    return await requireSuperAdminSession(requestHeaders);
  } catch (error) {
    if (error instanceof SuperAdminAccessError && error.status === 401) {
      redirect(buildAuthPathWithReturnTo("/login", requestHeaders.get(PATHNAME_HEADER) ?? "/internal", localeFromRequestHeaders(requestHeaders).locale));
    }
  }
  // redirect() works by throwing, so this has to run outside the catch.
  const canEnroll = await requireSuperAdminEnrollmentSession(requestHeaders).then(() => true, () => false);
  if (canEnroll) redirect("/internal/mfa/setup");
  notFound();
}
