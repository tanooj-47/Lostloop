import { getEnv } from "../../config/env.js";
import type { EmailMessage } from "./email-provider.js";

export function buildVerificationEmail(params: {
  to: string;
  fullName: string;
  rawToken: string;
}): EmailMessage {
  const env = getEnv();
  const verifyUrl = `${env.APP_BASE_URL}/verify-email?token=${encodeURIComponent(params.rawToken)}`;

  return {
    to: params.to,
    subject: "Verify your LostLoop email address",
    text: [
      `Hi ${params.fullName},`,
      "",
      "Welcome to LostLoop. Please verify your email address by visiting:",
      verifyUrl,
      "",
      "This link expires in 24 hours.",
      "If you did not create a LostLoop account, you can ignore this email.",
    ].join("\n"),
    html: `
      <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;">
        <h2 style="color:#0a1628;margin-top:0;">Verify your LostLoop email</h2>
        <p>Hi ${escapeHtml(params.fullName)},</p>
        <p>Welcome to LostLoop — <em>Find what was lost. Return what was found.</em></p>
        <p style="margin:24px 0;">
          <a href="${verifyUrl}" style="background:#2563eb;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block;">
            Verify Email Address
          </a>
        </p>
        <p style="font-size:13px;color:#475569;">Or copy this link into your browser:<br />${verifyUrl}</p>
        <p style="font-size:12px;color:#64748b;">This link expires in 24 hours.</p>
      </div>
    `,
  };
}

export function buildPasswordResetEmail(params: {
  to: string;
  fullName: string;
  rawToken: string;
}): EmailMessage {
  const env = getEnv();
  const resetUrl = `${env.APP_BASE_URL}/reset-password?token=${encodeURIComponent(params.rawToken)}`;

  return {
    to: params.to,
    subject: "Reset your LostLoop password",
    text: [
      `Hi ${params.fullName},`,
      "",
      "We received a request to reset your LostLoop password. Visit the link below:",
      resetUrl,
      "",
      "This link expires in 30 minutes and can only be used once.",
      "If you did not request a password reset, you can safely ignore this email.",
    ].join("\n"),
    html: `
      <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;">
        <h2 style="color:#0a1628;margin-top:0;">Reset your LostLoop password</h2>
        <p>Hi ${escapeHtml(params.fullName)},</p>
        <p>We received a request to reset your password.</p>
        <p style="margin:24px 0;">
          <a href="${resetUrl}" style="background:#0a1628;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block;">
            Reset Password
          </a>
        </p>
        <p style="font-size:13px;color:#475569;">Or copy this link into your browser:<br />${resetUrl}</p>
        <p style="font-size:12px;color:#64748b;">This link expires in 30 minutes and can only be used once.</p>
      </div>
    `,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
