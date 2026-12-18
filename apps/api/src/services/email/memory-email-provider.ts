import type { EmailMessage, EmailProvider } from "./email-provider.js";

export class InMemoryEmailProvider implements EmailProvider {
  public readonly sent: EmailMessage[] = [];

  async sendEmail(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
