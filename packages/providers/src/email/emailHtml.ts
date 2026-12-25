import { brand } from "@lobbystack/shared";

import { LOGO_CID } from "./emailLogo";

/** Branded HTML for transactional email. The plain text part is always sent too. */

const TEXT = "#3D3D3D";
const HEADING = "#0B0B0D";
const MUTED = "#6B7280";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Only web links become buttons; anything else stays in the text part. */
export function webUrl(value: string | undefined): string | undefined {
  return value && /^https?:\/\/[^\s"<>]+$/i.test(value) ? value : undefined;
}

export function heading(text: string): string {
  return `<h1 style="margin:0 0 24px;font-size:28px;font-weight:600;line-height:1.25;color:${HEADING};text-align:center;">${escapeHtml(text)}</h1>`;
}

export function paragraph(text: string): string {
  return `<p style="margin:0 0 24px;font-size:16px;line-height:1.6;color:${TEXT};text-align:center;">${escapeHtml(text)}</p>`;
}

export function note(text: string): string {
  return `<p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:${MUTED};text-align:center;">${escapeHtml(text)}</p>`;
}

export function codeBlock(code: string): string {
  return `<p style="margin:0 0 24px;padding:16px 24px;background-color:#F3F4F6;border-radius:16px;font-size:32px;font-weight:600;line-height:1.25;letter-spacing:8px;color:${HEADING};text-align:center;">${escapeHtml(code)}</p>`;
}

export function button(label: string, url: string): string {
  return `<table role="presentation" border="0" cellspacing="0" cellpadding="0" align="center" style="margin:0 auto 24px;"><tr><td style="border-radius:999px;background-color:${brand.colors.primary};"><a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 28px;font-size:16px;font-weight:600;color:${brand.colors.onPrimary};text-decoration:none;">${escapeHtml(label)}</a></td></tr></table>`;
}

/** For clients that block the button, and so the reader can see where it goes. */
export function fallbackLink(label: string, url: string): string {
  return `<p style="margin:0 0 12px;font-size:12px;line-height:1.5;color:${MUTED};text-align:center;word-break:break-all;">${escapeHtml(label)}<br /><a href="${escapeHtml(url)}" style="color:${MUTED};">${escapeHtml(url)}</a></p>`;
}

/** Free-form text such as an operator alert: keeps line breaks and links addresses. */
export function messageBlock(text: string): string {
  const linked = escapeHtml(text.trim()).replace(/https?:\/\/[^\s<]*[^\s<.,;:!?)]/g, (url) => `<a href="${url}" style="color:${HEADING};">${url}</a>`);
  return `<p style="margin:0;font-size:16px;line-height:1.6;color:${TEXT};word-break:break-word;">${linked.replace(/\r?\n/g, "<br />")}</p>`;
}

export function renderEmailLayout({ previewText, content, lang = "en" }: { previewText: string; content: string; lang?: "en" | "fr" }): string {
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>${escapeHtml(previewText)}</title>
    <style>
      :root { color-scheme: light; }
      @media only screen and (max-width: 620px) {
        .email-container { width: 100% !important; padding: 32px 20px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#F3F4F6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" border="0" cellspacing="0" cellpadding="0" width="100%">
      <tr>
        <td align="center" style="padding:48px 16px;">
          <table role="presentation" class="email-container" border="0" cellspacing="0" cellpadding="0" width="600" style="width:600px;max-width:600px;background-color:#FFFFFF;border-radius:24px;padding:48px;">
            <tr>
              <td align="center" style="padding-bottom:32px;">
                <img src="cid:${LOGO_CID}" width="180" height="52" alt="${escapeHtml(brand.name)}" style="display:block;border:0;font-size:18px;font-weight:700;color:${brand.colors.primary};" />
              </td>
            </tr>
            <tr>
              <td>
                ${content}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
