import { Router } from "express";
import { createAuthRouter } from "./auth.routes.js";
import { healthRouter } from "./health.routes.js";
import { usersRouter } from "./users.routes.js";

export function createV1Router(options?: { authRateLimitMax?: number }) {
  const router = Router();

  router.use("/health", healthRouter);
  router.use("/auth", createAuthRouter({ rateLimitMax: options?.authRateLimitMax }));
  router.use("/users", usersRouter);

  return router;
}

export const v1Router = createV1Router();
