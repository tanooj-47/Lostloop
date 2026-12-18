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

export function buildNotificationEmail(params: {
  to: string;
  fullName: string;
  subject: string;
  title: string;
  message: string;
  actionPath: string;
  actionLabel: string;
}): EmailMessage {
  const env = getEnv();
  const safePath =
    params.actionPath.startsWith("/") && !params.actionPath.startsWith("//")
      ? params.actionPath
      : "/";
  const actionUrl = `${env.APP_BASE_URL}${safePath}`;

  return {
    to: params.to,
    subject: params.subject,
    text: [
      `Hi ${params.fullName},`,
      "",
      params.title,
      params.message,
      "",
      `${params.actionLabel}: ${actionUrl}`,
      "",
      "You can manage your notification preferences anytime in your LostLoop Profile Settings.",
    ].join("\n"),
    html: `
      <div style="font-family:Inter,Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a;background:#f8fafc;">
        <div style="background:#0a1628;color:#ffffff;padding:16px 20px;border-radius:8px 8px 0 0;">
          <strong style="font-size:16px;letter-spacing:-0.01em;">LostLoop</strong>
          <span style="display:block;font-size:12px;color:#94a3b8;margin-top:2px;">Find what was lost. Return what was found.</span>
        </div>
        <div style="background:#ffffff;padding:24px;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 8px 8px;">
          <h2 style="color:#0a1628;margin-top:0;font-size:18px;">${escapeHtml(params.title)}</h2>
          <p style="margin:0 0 12px;">Hi ${escapeHtml(params.fullName)},</p>
          <p style="margin:0 0 20px;color:#334155;line-height:1.5;">${escapeHtml(params.message)}</p>
          <p style="margin:24px 0;">
            <a href="${escapeHtml(actionUrl)}" style="background:#2563eb;color:#ffffff;padding:12px 20px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block;">
              ${escapeHtml(params.actionLabel)}
            </a>
          </p>
          <p style="font-size:12px;color:#64748b;margin-bottom:0;">
            Manage notification settings in your LostLoop Profile. Never share private item identifiers outside verified claim reviews.
          </p>
        </div>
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
