/**
 * The platform's one texting number (`SHARED_SMS_FROM`). When set, every tenant's
 * texts leave from it instead of from the tenant's own number.
 */
export function sharedSmsSender(): string | null {
  const value = process.env.SHARED_SMS_FROM?.trim();
  if (!value) return null;
  if (!/^\+[1-9]\d{7,14}$/.test(value)) throw new Error("SHARED_SMS_FROM must be an E.164 number such as +18885550100.");
  return value;
}

/** A shared number says nothing about who is texting, so the text has to. */
export function withBusinessName(body: string, businessName: string): string {
  return body.toLowerCase().includes(businessName.toLowerCase()) ? body : `${businessName}: ${body}`;
}
