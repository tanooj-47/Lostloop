import pino from "pino";
import { getEnv } from "./env.js";

export function createLogger() {
  const env = getEnv();

  return pino({
    name: "lostloop-api",
    level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "req.body.password",
        "req.body.newPassword",
        "req.body.currentPassword",
        "req.body.identifyingDetails",
      ],
      censor: "[REDACTED]",
    },
  });
}

export const logger = createLogger();
