import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { getEnv } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { requestIdMiddleware } from "./middleware/request-id.js";
import { requestLogger } from "./middleware/request-logger.js";
import { createV1Router } from "./routes/v1/index.js";

export function createApp(options?: { authRateLimitMax?: number }) {
  const env = getEnv();
  const app = express();

  app.disable("x-powered-by");
  if (env.TRUST_PROXY > 0) {
    app.set("trust proxy", env.TRUST_PROXY);
  }
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN.split(",").map((origin) => origin.trim()),
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.use(requestIdMiddleware);
  app.use(requestLogger);

  app.use("/api/v1", createV1Router({ authRateLimitMax: options?.authRateLimitMax }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
