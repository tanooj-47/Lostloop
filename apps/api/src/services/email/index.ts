import { getEnv } from "../../config/env.js";
import { DeferredEmailProvider } from "./deferred-email-provider.js";
import type { EmailProvider } from "./email-provider.js";
import { InMemoryEmailProvider } from "./memory-email-provider.js";
import { ResendEmailProvider } from "./resend-email-provider.js";
import { SmtpEmailProvider } from "./smtp-email-provider.js";

let provider: EmailProvider | null = null;

export function getEmailProvider(): EmailProvider {
  if (!provider) {
    const env = getEnv();
    if (env.EMAIL_PROVIDER === "memory") {
      provider = new InMemoryEmailProvider();
    } else if (env.EMAIL_PROVIDER === "resend") {
      provider = new ResendEmailProvider();
    } else if (env.EMAIL_PROVIDER === "deferred") {
      provider = new DeferredEmailProvider();
    } else {
      provider = new SmtpEmailProvider();
    }
  }
  return provider;
}

export function setEmailProvider(customProvider: EmailProvider | null): void {
  provider = customProvider;
}
