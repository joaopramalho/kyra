import { isIP } from "node:net";

const refusedUrl = (message: string) => Object.assign(new Error(message), { status: 400 });

export function normalizeWebsiteSourceUrl(value: string): string {
  const trimmed = value.trim();
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(candidate)) throw refusedUrl("Enter a valid website URL.");
  const url = new URL(candidate);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw refusedUrl("Website URL must use HTTP or HTTPS.");
  if (url.username || url.password) throw refusedUrl("Website URL must not include credentials.");
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname === "localhost" || [".localhost", ".local", ".localdomain", ".home.arpa"].some((suffix) => hostname.endsWith(suffix)) || isIP(hostname.replace(/^\[|\]$/g, ""))) throw refusedUrl("Website URL must use a public hostname.");
  const path = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}
