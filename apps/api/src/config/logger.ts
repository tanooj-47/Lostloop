import pino from "pino";
import { getEnv } from "./env.js";

export function createLogger() {
  const env = getEnv();

  return pino({
    name: "lostloop-api",
    level: env.NODE_ENV === "test" ? "silent" : env.LOG_LEVEL,
    redact: {
      paths: ["req.headers.authorization", "req.headers.cookie"],
      censor: "[REDACTED]",
    },
  });
}

export const logger = createLogger();
