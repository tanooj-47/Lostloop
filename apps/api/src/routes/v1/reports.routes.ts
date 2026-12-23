import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import type {
  ApiSuccessResponse,
  ClaimSummary,
  MatchItem,
  MessageResponse,
  OwnerItemReport,
  PaginatedReports,
  PublicItemReport,
  ReportImageInfo,
} from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../errors/app-error.js";
import { optionalAuth, requireAuth, requireRole } from "../../middleware/auth.js";
import { requireCsrf } from "../../middleware/csrf.js";
import { assertDemoStaffAllowed } from "../../utils/demo-isolation.js";
import { createAuthRateLimiter } from "../../middleware/rate-limit.js";
import { validateBody } from "../../middleware/validate.js";
import {
  createReportSchema,
  listMyReportsQuerySchema,
  listReportsQuerySchema,
  updateReportSchema,
  updateReportStatusSchema,
  uuidParamSchema,
} from "../../schemas/report.schemas.js";
import { listReportClaims } from "../../services/claim.service.js";
import { flagReportForModeration } from "../../services/admin/moderation.service.js";
import {
  listMatchesForReport,
  processReportMatching,
  reembedOutdatedReports,
} from "../../services/matching/matching.service.js";
import {
  addReportImages,
  createReport,
  deleteReport,
  getReportById,
  getReportImageContent,
  listPublicReports,
  listUserReports,
  removeReportImage,
  updateReport,
  updateReportStatus,
} from "../../services/report.service.js";

function validateUuid(raw: string): string {
  const parsed = uuidParamSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("Invalid resource ID", {
      statusCode: 400,
      code: "INVALID_ID",
    });
  }
  return parsed.data;
}

export function createReportsRouter(options?: { rateLimitMax?: number }) {
  const router = Router();
  const env = getEnv();
  const writeLimiter = createAuthRateLimiter({
    max: options?.rateLimitMax ?? Math.max(env.AUTH_RATE_LIMIT_MAX, 30),
    windowMs: 15 * 60 * 1000,
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: env.MAX_IMAGE_SIZE_BYTES,
      files: env.MAX_IMAGES_PER_REPORT,
    },
  });

  router.get("/", async (req, res, next) => {
    try {
      const parsed = listReportsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid query parameters", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
          details: parsed.error.issues.map((issue) => ({
            field: issue.path.join(".") || undefined,
            message: issue.message,
          })),
        });
      }

      const data = await listPublicReports(parsed.data);
      const payload: ApiSuccessResponse<PaginatedReports> = {
        success: true,
        data,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/mine", requireAuth, async (req, res, next) => {
    try {
      const parsed = listMyReportsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid query parameters", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
        });
      }

      const reports = await listUserReports(req.auth!.userId, parsed.data.status);
      const payload: ApiSuccessResponse<OwnerItemReport[]> = {
        success: true,
        data: reports,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post("/", requireAuth, writeLimiter, validateBody(createReportSchema), async (req, res, next) => {
    try {
      const report = await createReport(req.auth!.userId, req.body);
      const payload: ApiSuccessResponse<OwnerItemReport> = {
        success: true,
        data: report,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(201).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/reembed",
    requireAuth,
    requireCsrf,
    requireRole("MODERATOR", "ADMIN"),
    async (req, res, next) => {
      try {
        assertDemoStaffAllowed(
          req.auth?.isDemoStaff,
          "Demo staff accounts cannot trigger production-wide re-embedding.",
        );
        const rawLimit = Number(req.query.batchSize ?? 25);
        const batchSize = Number.isFinite(rawLimit) ? rawLimit : 25;
        const result = await reembedOutdatedReports({ batchSize });
        res.status(200).json({
          success: true,
          data: result,
          ...(req.requestId ? { requestId: req.requestId } : {}),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/:id", optionalAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const report = await getReportById(id, req.auth);
      const payload: ApiSuccessResponse<PublicItemReport | OwnerItemReport> = {
        success: true,
        data: report,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/claims", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const claims = await listReportClaims(id, req.auth!);
      const payload: ApiSuccessResponse<ClaimSummary[]> = {
        success: true,
        data: claims,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/matches", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const includeDismissed = req.query.includeDismissed === "true";
      const matches = await listMatchesForReport(id, req.auth!, includeDismissed);
      const payload: ApiSuccessResponse<MatchItem[]> = {
        success: true,
        data: matches,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post("/:id/matches/refresh", requireAuth, writeLimiter, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      // Verify report ownership/staff access before triggering reprocessing
      await listMatchesForReport(id, req.auth!, true);
      const result = await processReportMatching(id, { force: true });
      const matches = await listMatchesForReport(id, req.auth!, false);
      const payload: ApiSuccessResponse<{
        processed: boolean;
        matchesUpserted: number;
        matches: MatchItem[];
      }> = {
        success: true,
        data: { ...result, matches },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id", requireAuth, validateBody(updateReportSchema), async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const report = await updateReport(id, req.auth!, req.body);
      const payload: ApiSuccessResponse<OwnerItemReport> = {
        success: true,
        data: report,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/:id/status",
    requireAuth,
    validateBody(updateReportStatusSchema),
    async (req, res, next) => {
      try {
        const id = validateUuid(String(req.params.id ?? ""));
        const report = await updateReportStatus(id, req.auth!, req.body.status);
        const payload: ApiSuccessResponse<OwnerItemReport> = {
          success: true,
          data: report,
          ...(req.requestId ? { requestId: req.requestId } : {}),
        };
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/:id/flag",
    requireAuth,
    requireCsrf,
    writeLimiter,
    validateBody(
      z.object({
        reason: z.string().trim().min(5, "Please provide at least 5 characters").max(500),
      }),
    ),
    async (req, res, next) => {
      try {
        const id = validateUuid(String(req.params.id ?? ""));
        const modCase = await flagReportForModeration(id, req.auth!.userId, req.body.reason);
        res.status(201).json({
          success: true,
          data: modCase,
          ...(req.requestId ? { requestId: req.requestId } : {}),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete("/:id", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      await deleteReport(id, req.auth!);
      const payload: ApiSuccessResponse<MessageResponse> = {
        success: true,
        data: { message: "Report deleted successfully." },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/:id/images",
    requireAuth,
    writeLimiter,
    (req, res, next) => {
      upload.array("images", env.MAX_IMAGES_PER_REPORT)(req, res, (err) => {
        if (err instanceof multer.MulterError) {
          next(
            new AppError(err.message, {
              statusCode: 400,
              code: "UPLOAD_ERROR",
            }),
          );
          return;
        }
        if (err) {
          next(err);
          return;
        }
        next();
      });
    },
    async (req, res, next) => {
      try {
        const id = validateUuid(String(req.params.id ?? ""));
        const files = Array.isArray(req.files) ? req.files : [];
        const images = await addReportImages(
          id,
          req.auth!,
          files.map((file) => ({ buffer: file.buffer, size: file.size })),
        );
        const payload: ApiSuccessResponse<ReportImageInfo[]> = {
          success: true,
          data: images,
          ...(req.requestId ? { requestId: req.requestId } : {}),
        };
        res.status(201).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/:id/images/:imageId", async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const imageId = validateUuid(String(req.params.imageId ?? ""));
      const { buffer, mimeType } = await getReportImageContent(id, imageId);

      res.setHeader("Content-Type", mimeType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", "inline");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id/images/:imageId", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const imageId = validateUuid(String(req.params.imageId ?? ""));
      await removeReportImage(id, imageId, req.auth!);
      const payload: ApiSuccessResponse<MessageResponse> = {
        success: true,
        data: { message: "Report image removed successfully." },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
