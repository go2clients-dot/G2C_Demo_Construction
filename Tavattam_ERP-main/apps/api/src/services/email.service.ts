import type { Env } from "../types";
import { ApiError } from "../lib/http";

export interface SendPasswordResetOptions {
  to: string;
  displayName?: string | null;
  resetLink: string;
}

export interface SentTestEmail {
  to: string;
  displayName?: string | null;
  subject: string;
  resetLink: string;
  sentAt: string;
}

const sentTestEmails: SentTestEmail[] = [];

export function getSentTestEmails(): SentTestEmail[] {
  return [...sentTestEmails];
}

export function getLastSentTestEmail(): SentTestEmail | undefined {
  return sentTestEmails[sentTestEmails.length - 1];
}

export function clearSentTestEmails(): void {
  sentTestEmails.length = 0;
}

export function isEmailServiceConfigured(env: Env): boolean {
  if ((env as any).TEST_EMAIL_DISABLED === "true" || (env as any).TEST_EMAIL_DISABLED === true) return false;
  if (env.RESEND_API_KEY && env.RESEND_API_KEY.trim().length > 0) return true;
  if (env.SEND_EMAIL) return true;
  if (env.ENVIRONMENT === "production") return false;
  if (env.ENVIRONMENT === "test" || process.env.NODE_ENV === "test" || (env as any).MOCK_EMAIL_DELIVERY === "true") return true;
  return false;
}

export async function sendPasswordResetEmail(env: Env, options: SendPasswordResetOptions): Promise<{ accepted: boolean }> {
  const { to, displayName, resetLink } = options;

  if (!isEmailServiceConfigured(env)) {
    throw new ApiError(
      503,
      "EMAIL_SERVICE_NOT_CONFIGURED",
      "Email service is not configured. Password reset instructions cannot be sent.",
    );
  }

  const subject = "Reset Your Password — G2C Construction";
  const greeting = displayName?.trim() ? `Hello ${displayName.trim()},` : "Hello,";

  const textContent = `${greeting}

We received a request to reset your password for G2C Construction.
Please use the secure link below to establish a new permanent password:

${resetLink}

This link is valid for 24 hours and can only be used once.
If you did not request this password reset, you can safely ignore this email. Your current password remains active.

— G2C Construction Administration`;

  const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Reset Your Password</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f7f6f4; margin: 0; padding: 32px 16px;">
  <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 12px; border: 1px solid #e7e5e4; padding: 32px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
    <div style="border-bottom: 2px solid #b45309; padding-bottom: 16px; margin-bottom: 24px;">
      <h2 style="margin: 0; color: #1c1917; font-size: 20px; font-weight: 700;">G2C Construction</h2>
      <p style="margin: 4px 0 0 0; color: #78716c; font-size: 13px;">Secure Password Setup</p>
    </div>

    <p style="color: #292524; font-size: 15px; line-height: 24px; margin: 0 0 16px 0;">${greeting}</p>
    <p style="color: #292524; font-size: 14px; line-height: 22px; margin: 0 0 24px 0;">
      A password reset was requested for your G2C Construction account (<strong>${to}</strong>). Click the button below to set your permanent password:
    </p>

    <div style="text-align: center; margin: 28px 0;">
      <a href="${resetLink}" style="display: inline-block; background-color: #b45309; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 12px 28px; border-radius: 8px;">
        Set New Password
      </a>
    </div>

    <p style="color: #78716c; font-size: 12px; line-height: 18px; margin: 24px 0 8px 0;">
      If the button above does not work, copy and paste this link into your browser:
    </p>
    <p style="background-color: #f5f5f4; border-radius: 6px; padding: 10px 12px; font-family: monospace; font-size: 12px; color: #44403c; word-break: break-all; margin: 0 0 24px 0;">
      ${resetLink}
    </p>

    <div style="border-top: 1px solid #f5f5f4; padding-top: 16px; margin-top: 24px;">
      <p style="color: #a8a29e; font-size: 12px; line-height: 18px; margin: 0;">
        This link is single-use and will expire in 24 hours.<br />
        If you did not request this reset, your account is safe and no changes have been made.
      </p>
    </div>
  </div>
</body>
</html>`;

  // 1. Resend API
  if (env.RESEND_API_KEY && env.RESEND_API_KEY.trim().length > 0) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM || "G2C Construction <no-reply@tavattam.com>",
          to: [to],
          subject,
          html: htmlContent,
          text: textContent,
        }),
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Email provider rejected delivery: ${res.status} ${errBody}`);
      }
      return { accepted: true };
    } catch (err: any) {
      throw new ApiError(502, "EMAIL_DELIVERY_FAILED", `Failed to send password reset email: ${err.message || String(err)}`);
    }
  }

  // 2. Cloudflare SendEmail binding
  if (env.SEND_EMAIL && typeof env.SEND_EMAIL.send === "function") {
    try {
      await env.SEND_EMAIL.send({
        from: env.EMAIL_FROM || "no-reply@tavattam.com",
        to,
        subject,
        text: textContent,
        html: htmlContent,
      });
      return { accepted: true };
    } catch (err: any) {
      throw new ApiError(502, "EMAIL_DELIVERY_FAILED", `Failed to send password reset email: ${err.message || String(err)}`);
    }
  }

  // 3. Test/Dev Sink
  if (
    (env.ENVIRONMENT === "test" || process.env.NODE_ENV === "test" || (env as any).MOCK_EMAIL_DELIVERY === "true") &&
    env.ENVIRONMENT !== "production" &&
    !(env as any).TEST_EMAIL_DISABLED
  ) {
    sentTestEmails.push({
      to,
      displayName,
      subject,
      resetLink,
      sentAt: new Date().toISOString(),
    });
    return { accepted: true };
  }

  throw new ApiError(
    503,
    "EMAIL_SERVICE_NOT_CONFIGURED",
    "Email service is not configured. Password reset instructions cannot be sent.",
  );
}
