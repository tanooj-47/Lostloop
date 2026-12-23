import { logger } from "../../config/logger.js";
import { AppError } from "../../errors/app-error.js";
import type { EmailMessage, EmailProvider } from "./email-provider.js";

export class EmailDeferredError extends AppError {
  constructor(message = "Email delivery is deferred because no email provider is configured") {
    super(message, {
      statusCode: 503,
      code: "EMAIL_DEFERRED",
    });
  }
}

export class DeferredEmailProvider implements EmailProvider {
  async sendEmail(message: EmailMessage): Promise<void> {
    logger.warn(
      { subject: message.subject },
      "Email delivery deferred (EMAIL_PROVIDER=deferred); message was not sent",
    );
    throw new EmailDeferredError();
  }
}
