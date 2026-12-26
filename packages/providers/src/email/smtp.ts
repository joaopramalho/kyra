import { createHash } from "node:crypto";

import nodemailer, { type Transporter } from "nodemailer";
import { assertCertificationRecipient, brand } from "@lobbystack/shared";

import { button, codeBlock, fallbackLink, heading, messageBlock, note, paragraph, renderEmailLayout, webUrl } from "./emailHtml";
import { LOGO_CID, LOGO_PNG_BASE64 } from "./emailLogo";

export type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password: string;
  from: string;
  replyTo?: string;
};

type TemplateName = "existing_account" | "verify_email" | "password_reset" | "invitation" | "operator_alert" | "feedback_submission" | "onboarding_followup" | "billing_checkout" | "account_suspended";

export class SmtpEmailProvider {
  private readonly transporter: Transporter;
  private readonly config: SmtpConfig;

  constructor(config: SmtpConfig, transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.username, pass: config.password },
  })) {
    this.config = config;
    this.transporter = transporter;
  }

  async sendTemplate(input: { template: TemplateName; to: string; subject: string; variables: Record<string, string>; idempotencyKey?: string; from?: string; replyTo?: string }): Promise<{ messageId: string }> {
    assertCertificationRecipient("email", input.to);
    const email = renderTemplate(input.template, input.subject, input.variables);
    // A per-message sender (the founder check-in) replaces the default reply-to
    // too, so replies reach that sender rather than the shared inbox.
    const replyTo = input.from ? input.replyTo : input.replyTo ?? this.config.replyTo;
    const result = await this.transporter.sendMail({
      from: input.from ?? this.config.from,
      ...(replyTo ? { replyTo } : {}),
      to: input.to,
      subject: input.subject,
      text: email.text,
      ...(email.html ? { html: email.html, attachments: [{ filename: "logo.png", content: Buffer.from(LOGO_PNG_BASE64, "base64"), contentType: "image/png", cid: LOGO_CID }] } : {}),
      ...(input.idempotencyKey ? { messageId: `<${createHash("sha256").update(input.idempotencyKey).digest("hex")}@mail.lobbystack.internal>` } : {}),
    });
    return { messageId: result.messageId };
  }
}

/** Says only whether the provider answered, and with which status. */
class EmailProviderError extends Error {
  override name = "EmailProviderError";
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(input: { status?: number; code?: string }) {
    super("EMAIL_PROVIDER_UNAVAILABLE");
    this.status = input.status;
    this.code = input.code;
  }
}

/**
 * Transactional email over Resend HTTPS. Reuses the SMTP provider's templates
 * and stable outbox idempotency key, without opening blocked SMTP ports.
 */
export class ResendTransactionalEmailProvider {
  constructor(private readonly config: {
    apiKey: string;
    from: string;
    replyTo?: string;
    fetch?: typeof fetch;
  }) {
    if (!/^re_[A-Za-z0-9_-]{8,}$/.test(config.apiKey)) {
      throw new Error("RESEND_CONFIGURATION_REQUIRED");
    }
  }

  async sendTemplate(input: Parameters<SmtpEmailProvider["sendTemplate"]>[0]): Promise<{ messageId: string }> {
    assertCertificationRecipient("email", input.to);
    const email = renderTemplate(input.template, input.subject, input.variables);
    // An explicit sender must not inherit the application's default reply-to.
    const replyTo = input.from ? input.replyTo : input.replyTo ?? this.config.replyTo;
    const payload = {
      from: input.from ?? this.config.from,
      to: [input.to],
      subject: input.subject,
      text: email.text,
      ...(email.html ? { html: email.html, attachments: [{ filename: "logo.png", content: LOGO_PNG_BASE64, content_type: "image/png", content_id: LOGO_CID }] } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
    };

    try {
      const response = await (this.config.fetch ?? fetch)("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
          ...(input.idempotencyKey ? { "Idempotency-Key": createHash("sha256").update(input.idempotencyKey).digest("hex") } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new EmailProviderError({ status: response.status });
      const result: unknown = await response.json();
      const messageId = result !== null && typeof result === "object" && "id" in result
        ? (result as { id: unknown }).id
        : undefined;
      if (typeof messageId !== "string" || messageId.length === 0) {
        throw new EmailProviderError({});
      }
      return { messageId };
    } catch (error) {
      // Do not leak credentials, recipients or provider responses into job logs.
      throw error instanceof EmailProviderError ? error : new EmailProviderError({ code: "EMAIL_NETWORK_ERROR" });
    }
  }
}

function renderTemplate(template: TemplateName, subject: string, variables: Record<string, string>): { text: string; html?: string } {
  const text = templateBody(template, variables);
  const content = templateHtml(template, subject, variables);
  if (!content) return { text };
  return { text, html: renderEmailLayout({ previewText: subject, content: content.join(""), lang: template === "existing_account" && variables.locale === "fr" ? "fr" : "en" }) };
}

/** Undefined sends plain text only. */
function templateHtml(template: TemplateName, subject: string, variables: Record<string, string>): string[] | undefined {
  const url = webUrl(variables.url);
  const ignore = "If you did not request this, you can safely ignore this email.";
  switch (template) {
    case "verify_email":
    case "password_reset": {
      const reset = template === "password_reset";
      const title = reset ? "Reset your password" : "Verify your email address";
      if (variables.code) {
        return [
          heading(title),
          paragraph(reset ? `Enter this code to choose a new password for your ${brand.name} account.` : `Enter this verification code to finish setting up your ${brand.name} account.`),
          codeBlock(variables.code),
          note("This code expires in 10 minutes."),
          note(ignore),
        ];
      }
      if (!url) return undefined;
      const label = reset ? "Choose a new password" : "Verify email";
      return [heading(title), button(label, url), note(ignore), fallbackLink("Or open this link:", url)];
    }
    case "invitation":
      return url ? [
        heading("You're invited"),
        paragraph(`You have been invited to join ${brand.name}. Accept the invitation to set up your account.`),
        button("Accept invitation", url),
        note("If you weren't expecting this invitation, you can ignore this email."),
        fallbackLink("Or open this link:", url),
      ] : undefined;
    case "existing_account": {
      const signInUrl = webUrl(variables.signInUrl);
      const resetUrl = webUrl(variables.resetUrl);
      if (!signInUrl || !resetUrl) return undefined;
      const french = variables.locale === "fr";
      return [
        heading(french ? "Vous avez déjà un compte" : "You already have an account"),
        paragraph(french ? `Connectez-vous à ${brand.name} pour continuer.` : `Sign in to ${brand.name} to continue.`),
        button(french ? "Se connecter" : "Sign in", signInUrl),
        fallbackLink(french ? "Mot de passe oublié ?" : "Forgot your password?", resetUrl),
        note(french ? "Si vous n’avez pas demandé la création d’un compte, ignorez cet e-mail." : "If you did not request an account, you can ignore this email."),
      ];
    }
    case "operator_alert":
    case "feedback_submission":
      return [heading(subject), messageBlock(templateBody(template, variables))];
    case "billing_checkout":
      return url ? [
        heading("Your payment link"),
        paragraph(`${variables.name ? `Hi ${variables.name}, here` : "Here"} is the link to start your ${brand.name} plan.`),
        messageBlock(checkoutTerms(variables)),
        button("Pay securely", url),
        note("The payment page is run by Stripe. The link works for one payment. If you weren't expecting this email, you can ignore it."),
        fallbackLink("Or open this link:", url),
      ] : undefined;
    case "account_suspended": {
      const invoiceUrl = webUrl(variables.invoiceUrl);
      return url ? [
        heading("Your account is suspended"),
        paragraph(suspensionReason(variables)),
        paragraph(suspensionEffect),
        button("Fix the payment", url),
        ...(invoiceUrl ? [fallbackLink("You can also pay the open invoice without signing in:", invoiceUrl)] : []),
        fallbackLink("Or open this link:", url),
      ] : undefined;
    }
    // A personal note from the founder reads as one only in plain text.
    case "onboarding_followup":
      return undefined;
  }
}

const checkoutTerms = (variables: Record<string, string>) => [
  ...(variables.setup ? [`Setup (one time): ${variables.setup}`] : []),
  `Monthly plan: ${variables.monthly ?? ""}`,
  `Due today: ${variables.today ?? ""}, plus any tax`,
].join("\n");
const suspensionReason = (variables: Record<string, string>) => variables.reason === "canceled"
  ? `Your ${brand.name} subscription was canceled, so your account is suspended.`
  : `Your monthly ${brand.name} payment didn't go through, so your account is suspended. It is unlocked as soon as the payment is made.`;
const suspensionEffect = "Until then, the receptionist doesn't answer and your dashboard is locked. We'll email you every new lead that comes in, so you can reply yourself.";

function templateBody(template: TemplateName, variables: Record<string, string>): string {
  switch (template) {
    case "existing_account":
      return variables.locale === "fr"
        ? `Vous avez déjà un compte ${brand.name}. Connectez-vous pour continuer : ${variables.signInUrl}. Mot de passe oublié ? ${variables.resetUrl}. Si vous n’avez pas demandé la création d’un compte, ignorez cet e-mail.`
        : `You already have a ${brand.name} account. Sign in to continue: ${variables.signInUrl}. Forgot your password? ${variables.resetUrl}. If you did not request an account, ignore this email.`;
    case "verify_email":
      return variables.code
        ? `Your ${brand.name} email verification code is: ${variables.code}. It expires in 10 minutes.`
        : `Verify your ${brand.name} email address using this link: ${variables.url ?? ""}`;
    case "password_reset":
      return variables.code
        ? `Your ${brand.name} password reset code is: ${variables.code}. It expires in 10 minutes.`
        : `Reset your ${brand.name} password using this link: ${variables.url ?? ""}`;
    case "invitation":
      return `You have been invited to join ${brand.name}. Accept the invitation here: ${variables.url ?? ""}`;
    case "operator_alert":
      return variables.message ?? `${brand.name} operator notification`;
    case "feedback_submission":
      return variables.body ?? `${brand.name} dashboard feedback`;
    case "onboarding_followup":
      return onboardingFollowupBody(variables);
    case "billing_checkout":
      return `${variables.name ? `Hi ${variables.name}, here` : "Here"} is the link to start your ${brand.name} plan.\n\n${checkoutTerms(variables)}\n\nPay securely with Stripe: ${variables.url ?? ""}\n\nThe link works for one payment. If you weren't expecting this email, you can ignore it.`;
    case "account_suspended":
      return `${suspensionReason(variables)}\n\n${suspensionEffect}\n\nFix the payment: ${variables.url ?? ""}${variables.invoiceUrl ? `\n\nPay the open invoice without signing in: ${variables.invoiceUrl}` : ""}`;
  }
}

function onboardingFollowupBody(variables: Record<string, string>): string {
  const sender = variables.senderName ?? "";
  const business = variables.businessName ?? "";
  if (variables.locale === "fr") {
    return [
      variables.firstName ? `Bonjour ${variables.firstName},` : "Bonjour,",
      "",
      `Je suis ${sender}, le fondateur de ${brand.name}. Vous avez configuré une réceptionniste pour ${business} hier. Merci de l'avoir essayée.`,
      "",
      "J'aimerais savoir ce que vous en avez pensé :",
      "",
      "1. Avez-vous aimé l'expérience ? Qu'est-ce qui a bien fonctionné, et qu'est-ce qui clochait ?",
      "2. Que devrions-nous améliorer ?",
      "3. Comptez-vous l'utiliser pour vrai, avec votre propre numéro de téléphone ? Sinon, qu'est-ce qui vous en empêche ?",
      "",
      "Vous pouvez répondre à ce courriel, et deux lignes suffiraient !",
      "",
      "Merci encore,",
      sender,
      `Fondateur, ${brand.name}`,
    ].join("\n");
  }
  return [
    variables.firstName ? `Hi ${variables.firstName},` : "Hi,",
    "",
    `I'm ${sender}, the founder of ${brand.name}. You set up a receptionist for ${business} yesterday. Thanks for giving it a try.`,
    "",
    "I'd love to hear what you thought:",
    "",
    "1. Did you like it? What worked, and what felt off?",
    "2. What should we improve?",
    "3. Do you plan to use it for real, with your own phone number? If not, what's stopping you?",
    "",
    "You can reply to this email, and two lines would be plenty!",
    "",
    "Thanks again,",
    sender,
    `Founder, ${brand.name}`,
  ].join("\n");
}
