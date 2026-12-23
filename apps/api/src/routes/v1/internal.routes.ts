import crypto from "node:crypto";
import { Router } from "express";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../errors/app-error.js";
import {
  drainPendingDetectionJobs,
  scheduleRecurringReconciliation,
} from "../../services/admin/detection-queue.service.js";
import { drainPendingMatchingJobs } from "../../services/matching/queue.js";
import { listPendingOutboxIds, processOutboxEvent } from "../../services/notifications/notification.service.js";

export function createInternalRouter() {
  const router = Router();
  let isDraining = false;

  router.post("/cron/drain", async (req, res, next) => {
    try {
      const secret = getEnv().INTERNAL_CRON_SECRET.trim();
      if (!secret) {
        throw new AppError("Internal cron endpoint is not configured", {
          statusCode: 503,
          code: "CRON_NOT_CONFIGURED",
        });
      }

      const authHeader = req.headers.authorization ?? "";
      const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const expectedBuf = Buffer.from(secret, "utf8");
      const providedBuf = Buffer.from(token, "utf8");
      if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
        throw new AppError("Unauthorized internal cron request", {
          statusCode: 401,
          code: "UNAUTHORIZED",
        });
      }

      if (isDraining) {
        res.status(200).json({
          success: true,
          data: { skipped: true, reason: "already_draining" },
        });
        return;
      }

      isDraining = true;
      try {
        const matchingDrained = await drainPendingMatchingJobs(`cron-${process.pid}`, 25);
        await scheduleRecurringReconciliation().catch(() => null);
        const detectionDrained = await drainPendingDetectionJobs(`cron-${process.pid}`, 25);

        const emailDeferred = getEnv().EMAIL_PROVIDER === "deferred";
        let notificationsDrained = 0;
        if (!emailDeferred) {
          const pendingOutboxIds = await listPendingOutboxIds(25);
          for (const outboxId of pendingOutboxIds) {
            try {
              await processOutboxEvent(outboxId, { maxAttempts: 4 });
              notificationsDrained += 1;
            } catch {
              // Recorded on notification_outbox for retry
            }
          }
        }

        res.status(200).json({
          success: true,
          data: {
            skipped: false,
            matchingDrained,
            detectionDrained,
            notificationsDrained,
            emailDeferred,
          },
        });
      } finally {
        isDraining = false;
      }
    } catch (err) {
      next(err);
    }
  });

  return router;
}
