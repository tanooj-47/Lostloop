import { getEnv } from "../../config/env.js";
import type { EmailProvider } from "./email-provider.js";
import { InMemoryEmailProvider } from "./memory-email-provider.js";
import { SmtpEmailProvider } from "./smtp-email-provider.js";

let provider: EmailProvider | null = null;

export function getEmailProvider(): EmailProvider {
  if (!provider) {
    const env = getEnv();
    provider =
      env.EMAIL_PROVIDER === "memory" ? new InMemoryEmailProvider() : new SmtpEmailProvider();
  }
  return provider;
}

export function setEmailProvider(customProvider: EmailProvider | null): void {
  provider = customProvider;
}
