import { Router } from "express";
import { createAuthRouter } from "./auth.routes.js";
import { createClaimsRouter } from "./claims.routes.js";
import { createHandoversRouter } from "./handovers.routes.js";
import { healthRouter } from "./health.routes.js";
import { createMatchesRouter } from "./matches.routes.js";
import { createNotificationsRouter } from "./notifications.routes.js";
import { createReportsRouter } from "./reports.routes.js";
import { createAdminRouter } from "./admin.routes.js";
import { createInternalRouter } from "./internal.routes.js";
import { usersRouter } from "./users.routes.js";

export function createV1Router(options?: { authRateLimitMax?: number }) {
  const router = Router();

  router.use("/health", healthRouter);
  router.use("/auth", createAuthRouter({ rateLimitMax: options?.authRateLimitMax }));
  router.use("/users", usersRouter);
  router.use("/reports", createReportsRouter({ rateLimitMax: options?.authRateLimitMax }));
  router.use("/claims", createClaimsRouter({ rateLimitMax: options?.authRateLimitMax }));
  router.use("/handovers", createHandoversRouter());
  router.use("/matches", createMatchesRouter());
  router.use("/notifications", createNotificationsRouter());
  router.use("/admin", createAdminRouter({ rateLimitMax: options?.authRateLimitMax }));
  router.use("/internal", createInternalRouter());

  return router;
}

export const v1Router = createV1Router();
