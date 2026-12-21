import { getEnv } from "../../config/env.js";
import type { EmailMessage, EmailProvider } from "./email-provider.js";

export class ResendEmailProvider implements EmailProvider {
  private readonly apiKey: string;
  private readonly from: string;

  constructor(options?: { apiKey?: string; from?: string }) {
    const env = getEnv();
    this.apiKey = (options?.apiKey ?? env.RESEND_API_KEY).trim();
    this.from = options?.from ?? env.EMAIL_FROM;
    if (!this.apiKey) {
      throw new Error("RESEND_API_KEY is required for ResendEmailProvider");
    }
  }

  async sendEmail(message: EmailMessage): Promise<void> {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Resend API failed (${res.status}): ${body.slice(0, 300)}`);
    }
  }
}
