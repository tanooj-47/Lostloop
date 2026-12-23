import type { Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { requireCsrf } from "../../middleware/csrf.js";
import { createAuthRateLimiter } from "../../middleware/rate-limit.js";
import { assertDemoStaffAllowed } from "../../utils/demo-isolation.js";
import { getAdminAnalyticsOverview } from "../../services/admin/analytics.service.js";
import { listAdminAuditLogs, type AuditTargetType } from "../../services/admin/audit.service.js";
import {
  getSuspiciousAlertById,
  listSuspiciousAlerts,
  runSuspiciousActivityScan,
  updateSuspiciousAlert,
} from "../../services/admin/detection.service.js";
import { getDetectionWorkerStatus } from "../../services/admin/detection-queue.service.js";
import {
  getAdminReportDetail,
  getAdminUserDetail,
  listAdminReports,
  listAdminUsers,
  listModerationQueue,
  moderateReport,
  updateModerationCase,
  updateUserRestriction,
} from "../../services/admin/moderation.service.js";
function sendSuccess<T>(req: Request, res: Response, data: T, status = 200) {
  res.status(status).json({
    success: true,
    data,
    ...(req.requestId ? { requestId: req.requestId } : {}),
  });
}

const uuidParamSchema = z.string().uuid();
const dateStrSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();
const paginationSchema = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const adminReportsQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  reportType: z.enum(["LOST", "FOUND"]).optional(),
  category: z
    .enum([
      "ELECTRONICS",
      "DOCUMENTS",
      "KEYS",
      "WALLET_BAG",
      "CLOTHING",
      "ACCESSORIES",
      "BOOKS",
      "OTHER",
    ])
    .optional(),
  status: z.enum(["OPEN", "PENDING_RETURN", "CLOSED"]).optional(),
  moderationStatus: z
    .enum(["PENDING_REVIEW", "APPROVED", "HIDDEN", "REJECTED", "REMOVED"])
    .optional(),
  ownerId: z.string().uuid().optional(),
  dateFrom: dateStrSchema,
  dateTo: dateStrSchema,
  includeDeleted: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  ...paginationSchema,
});

const moderateReportSchema = z.object({
  action: z.enum(["APPROVE", "HIDE", "RESTORE", "REJECT", "REMOVE"]),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters").max(500),
});

const moderationQueueQuerySchema = z.object({
  status: z.enum(["OPEN", "IN_REVIEW", "RESOLVED", "DISMISSED"]).optional(),
  sourceType: z
    .enum(["NEW_REPORT", "USER_FLAG", "AUTO_FLAG", "SUSPICIOUS_ACTIVITY"])
    .optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  ...paginationSchema,
});

const updateModerationCaseSchema = z.object({
  status: z.enum(["IN_REVIEW", "RESOLVED", "DISMISSED"]),
  notes: z.string().trim().min(3, "Notes must be at least 3 characters").max(500),
});

const adminUsersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  role: z.enum(["USER", "MODERATOR", "ADMIN"]).optional(),
  isActive: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  minViolations: z.coerce.number().int().min(0).optional(),
  ...paginationSchema,
});

const userRestrictionSchema = z.object({
  action: z.enum(["SUSPEND", "REINSTATE"]),
  reason: z.string().trim().min(3, "Reason must be at least 3 characters").max(500),
  suspendedUntil: z.string().datetime().nullable().optional(),
});

const alertsQuerySchema = z.object({
  status: z.enum(["OPEN", "UNDER_REVIEW", "RESOLVED", "DISMISSED"]).optional(),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional(),
  ruleCode: z.string().trim().max(80).optional(),
  targetUserId: z.string().uuid().optional(),
  ...paginationSchema,
});

const updateAlertSchema = z.object({
  status: z.enum(["UNDER_REVIEW", "RESOLVED", "DISMISSED"]),
  notes: z.string().trim().min(3, "Investigation notes must be at least 3 characters").max(500),
});

const analyticsQuerySchema = z.object({
  from: dateStrSchema,
  to: dateStrSchema,
});

const auditLogsQuerySchema = z.object({
  targetType: z
    .enum(["REPORT", "USER", "MODERATION_CASE", "SUSPICIOUS_ALERT"])
    .optional(),
  action: z.string().trim().max(80).optional(),
  actorUserId: z.string().uuid().optional(),
  ...paginationSchema,
});

export function createAdminRouter(options?: { rateLimitMax?: number }) {
  const router = Router();
  const sensitiveLimiter = createAuthRateLimiter({
    max: options?.rateLimitMax ?? 60,
    windowMs: 15 * 60 * 1000,
  });

  // All /api/v1/admin/* endpoints require authenticated MODERATOR or ADMIN
  router.use(requireAuth, requireRole("MODERATOR", "ADMIN"));

  // Analytics overview
  router.get("/analytics", async (req, res, next) => {
    try {
      const query = analyticsQuerySchema.parse(req.query);
      const data = await getAdminAnalyticsOverview({ ...query, isDemoStaff: req.auth?.isDemoStaff });
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  // Reports moderation management
  router.get("/reports", async (req, res, next) => {
    try {
      const query = adminReportsQuerySchema.parse(req.query);
      const data = await listAdminReports({ ...query, isDemoStaff: req.auth?.isDemoStaff });
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/reports/:id", async (req, res, next) => {
    try {
      const id = uuidParamSchema.parse(req.params.id);
      const data = await getAdminReportDetail(id, req.auth);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/reports/:id/moderation", requireCsrf, sensitiveLimiter, async (req, res, next) => {
    try {
      const id = uuidParamSchema.parse(req.params.id);
      const body = moderateReportSchema.parse(req.body);
      const data = await moderateReport(id, req.auth!, body);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  // Centralized moderation queue
  router.get("/moderation-queue", async (req, res, next) => {
    try {
      const query = moderationQueueQuerySchema.parse(req.query);
      const data = await listModerationQueue({ ...query, isDemoStaff: req.auth?.isDemoStaff });
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/moderation-queue/:id", requireCsrf, sensitiveLimiter, async (req, res, next) => {
    try {
      const id = uuidParamSchema.parse(req.params.id);
      const body = updateModerationCaseSchema.parse(req.body);
      const data = await updateModerationCase(id, req.auth!, body);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  // User management (ADMIN-only for suspend/reinstate)
  router.get("/users", async (req, res, next) => {
    try {
      const query = adminUsersQuerySchema.parse(req.query);
      const data = await listAdminUsers({ ...query, isDemoStaff: req.auth?.isDemoStaff });
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/users/:id", async (req, res, next) => {
    try {
      const id = uuidParamSchema.parse(req.params.id);
      const data = await getAdminUserDetail(id, req.auth);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/users/:id/status",
    requireRole("ADMIN"),
    requireCsrf,
    sensitiveLimiter,
    async (req, res, next) => {
      try {
        const id = uuidParamSchema.parse(req.params.id);
        const body = userRestrictionSchema.parse(req.body);
        const data = await updateUserRestriction(id, req.auth!, body);
        sendSuccess(req, res, data);
      } catch (err) {
        next(err);
      }
    },
  );

  // Suspicious activity detection & investigation
  router.get("/suspicious-activity/status", async (req, res, next) => {
    try {
      const data = await getDetectionWorkerStatus();
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.post("/suspicious-activity/scan", requireCsrf, sensitiveLimiter, async (req, res, next) => {
    try {
      assertDemoStaffAllowed(
        req.auth?.isDemoStaff,
        "Demo staff accounts cannot trigger production-wide suspicious activity scans.",
      );
      const data = await runSuspiciousActivityScan(req.auth!);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/suspicious-activity", async (req, res, next) => {
    try {
      const query = alertsQuerySchema.parse(req.query);
      const data = await listSuspiciousAlerts({ ...query, isDemoStaff: req.auth?.isDemoStaff });
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/suspicious-activity/:id", async (req, res, next) => {
    try {
      const id = uuidParamSchema.parse(req.params.id);
      const data = await getSuspiciousAlertById(id, req.auth);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/suspicious-activity/:id", requireCsrf, sensitiveLimiter, async (req, res, next) => {
    try {
      const id = uuidParamSchema.parse(req.params.id);
      const body = updateAlertSchema.parse(req.body);
      const data = await updateSuspiciousAlert(id, req.auth!, body);
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  // Immutable audit history
  router.get("/audit-logs", async (req, res, next) => {
    try {
      const query = auditLogsQuerySchema.parse(req.query);
      const data = await listAdminAuditLogs({
        ...query,
        targetType: query.targetType as AuditTargetType | undefined,
        isDemoStaff: req.auth?.isDemoStaff,
      });
      sendSuccess(req, res, data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
