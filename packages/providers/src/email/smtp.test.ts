import { afterEach, describe, expect, it, vi } from "vitest";

import { SmtpEmailProvider } from "./smtp";

afterEach(() => vi.unstubAllEnvs());

describe("SMTP delivery", () => {
  it("blocks unapproved certification recipients before SMTP delivery", async () => {
    vi.stubEnv("LOBBYSTACK_CERTIFICATION_MODE", "true");
    vi.stubEnv("LOBBYSTACK_CERTIFICATION_EMAILS", "approved@example.invalid");
    const sendMail = vi.fn().mockResolvedValue({ messageId: "fixture" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    await expect(provider.sendTemplate({ template: "operator_alert", to: "other@example.invalid", subject: "Test", variables: {} })).rejects.toThrow("CERTIFICATION_RECIPIENT_BLOCKED");
    expect(sendMail).not.toHaveBeenCalled();
    await provider.sendTemplate({ template: "operator_alert", to: "approved@example.invalid", subject: "Test", variables: {} });
    expect(sendMail).toHaveBeenCalledOnce();
  });
  it("sends the onboarding follow-up as plain text from the founder, with replies going to the founder", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test", replyTo: "support@example.test" }, { sendMail } as never);
    await provider.sendTemplate({ template: "onboarding_followup", to: "owner@example.test", from: "Raphael <raphael@example.test>", subject: "How'd you like Lead My Company?", variables: { locale: "en", firstName: "Sam", businessName: "Acme Dental", senderName: "Raphael" } });
    const sent = sendMail.mock.calls[0]?.[0];
    expect(sent.from).toBe("Raphael <raphael@example.test>");
    expect(sent.replyTo).toBeUndefined();
    expect(sent.html).toBeUndefined();
    expect(sent.text).toMatch(/^Hi Sam,\n/);
    expect(sent.text).toContain("I'm Raphael, the founder of Lead My Company. You set up a receptionist for Acme Dental yesterday.");
    expect(sent.text).toContain("3. Do you plan to use it for real, with your own phone number?");
    expect(sent.text).toContain("You can reply to this email, and two lines would be plenty!\n\nThanks again,\nRaphael\nFounder, Lead My Company");
    await provider.sendTemplate({ template: "onboarding_followup", to: "owner@example.test", subject: "Qu'avez-vous pensé de Lead My Company ?", variables: { locale: "fr", firstName: "", businessName: "Clinique", senderName: "Raphael" } });
    const french = sendMail.mock.calls[1]?.[0];
    expect(french.from).toBe("no-reply@example.test");
    expect(french.replyTo).toBe("support@example.test");
    expect(french.text).toMatch(/^Bonjour,\n/);
    expect(french.text).toContain("une réceptionniste pour Clinique hier");
  });
  it("sends reset codes as codes while preserving previously issued reset links", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    await provider.sendTemplate({ template: "password_reset", to: "recipient@example.test", subject: "Reset", variables: { code: "123456" } });
    expect(sendMail.mock.calls[0]?.[0].text).toBe("Your Lead My Company password reset code is: 123456. It expires in 10 minutes.");
    await provider.sendTemplate({ template: "password_reset", to: "recipient@example.test", subject: "Reset", variables: { url: "https://example.test/reset" } });
    expect(sendMail.mock.calls[1]?.[0].text).toContain("using this link: https://example.test/reset");
  });
  it("sends email verification codes while preserving email-change links", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    await provider.sendTemplate({ template: "verify_email", to: "recipient@example.test", subject: "Verify", variables: { code: "123456" } });
    expect(sendMail.mock.calls[0]?.[0].text).toBe("Your Lead My Company email verification code is: 123456. It expires in 10 minutes.");
    // Gmail drops inline SVG, so the brand is written out.
    expect(sendMail.mock.calls[0]?.[0].html).not.toContain("<svg");
    expect(sendMail.mock.calls[0]?.[0].html).toContain('src="cid:lmc-logo"');
    expect(sendMail.mock.calls[0]?.[0].attachments).toEqual([expect.objectContaining({ cid: "lmc-logo", contentType: "image/png" })]);
    expect(sendMail.mock.calls[0]?.[0].html).toContain("Verify your email address");
    expect(sendMail.mock.calls[0]?.[0].html).toContain(">123456</p>");
    await provider.sendTemplate({ template: "verify_email", to: "recipient@example.test", subject: "Verify", variables: { url: "https://example.test/verify" } });
    expect(sendMail.mock.calls[1]?.[0].text).toContain("using this link: https://example.test/verify");
    expect(sendMail.mock.calls[1]?.[0].html).toContain('href="https://example.test/verify"');
  });
  it("escapes verification email content before rendering branded HTML", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    await provider.sendTemplate({ template: "verify_email", to: "recipient@example.test", subject: "Verify <email>", variables: { code: "12<345" } });
    const html = sendMail.mock.calls[0]?.[0].html;
    expect(html).toContain("<title>Verify &lt;email&gt;</title>");
    expect(html).toContain(">12&lt;345</p>");
    expect(html).not.toContain(">12<345</p>");
  });
  it("renders every transactional template as HTML with the same links as the text", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    const send = async (template: Parameters<typeof provider.sendTemplate>[0]["template"], variables: Record<string, string>) => {
      await provider.sendTemplate({ template, to: "recipient@example.test", subject: "Subject", variables });
      return sendMail.mock.calls.at(-1)?.[0].html as string | undefined;
    };
    expect(await send("invitation", { url: "https://example.test/accept?a=1&b=2" })).toContain('href="https://example.test/accept?a=1&amp;b=2"');
    expect(await send("password_reset", { code: "654321" })).toContain(">654321</p>");
    const existing = await send("existing_account", { locale: "fr", signInUrl: "https://example.test/login", resetUrl: "https://example.test/forgot" });
    expect(existing).toContain('<html lang="fr">');
    expect(existing).toContain('href="https://example.test/forgot"');
    const alert = await send("operator_alert", { message: "New lead <script>\nOpen https://example.test/inbox." });
    expect(alert).toContain("New lead &lt;script&gt;<br />Open <a href=\"https://example.test/inbox\"");
    expect(await send("feedback_submission", { body: "Love it" })).toContain("Love it");
    expect(await send("invitation", { url: "javascript:alert(1)" })).toBeUndefined();
  });
  it("sends the payment link and the suspension notice with the same facts in text and HTML", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    const send = async (template: "billing_checkout" | "account_suspended", variables: Record<string, string>) => {
      await provider.sendTemplate({ template, to: "recipient@example.test", subject: "Subject", variables });
      return sendMail.mock.calls.at(-1)?.[0] as { html: string; text: string };
    };
    const checkout = await send("billing_checkout", { name: "Lee <b>", url: "https://buy.stripe.test/x", setup: "$500.00", monthly: "$300.00", today: "$800.00" });
    for (const body of [checkout.html, checkout.text]) for (const fact of ["https://buy.stripe.test/x", "$500.00", "$300.00", "$800.00"]) expect(body).toContain(fact);
    expect(checkout.html).toContain("Lee &lt;b&gt;");
    const suspended = await send("account_suspended", { name: "Sunny Air", reason: "payment_failed", url: "https://app.example.test/payment-required", invoiceUrl: "https://invoice.stripe.test/i" });
    for (const body of [suspended.html, suspended.text]) for (const fact of ["https://app.example.test/payment-required", "https://invoice.stripe.test/i"]) expect(body).toContain(fact);
  });
  it("uses a stable privacy-safe Message-ID for retries", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "provider-id" });
    const provider = new SmtpEmailProvider({ host: "localhost", port: 1025, secure: false, username: "", password: "", from: "no-reply@example.test" }, { sendMail } as never);
    const input = { template: "verify_email" as const, to: "recipient@example.test", subject: "Verify", variables: { url: "https://example.test/verify" }, idempotencyKey: "auth-email:stable" };
    await provider.sendTemplate(input);
    await provider.sendTemplate(input);
    const first = sendMail.mock.calls[0]?.[0].messageId;
    expect(first).toBe(sendMail.mock.calls[1]?.[0].messageId);
    expect(first).not.toContain("recipient");
  });
});
