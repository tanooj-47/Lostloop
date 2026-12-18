import { Router } from "express";
import multer from "multer";
import type {
  ApiSuccessResponse,
  ClaimDetail,
  ClaimEvidenceAttachment,
  ClaimEvidencePayload,
  ClaimSummary,
} from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../errors/app-error.js";
import { requireAuth } from "../../middleware/auth.js";
import { createAuthRateLimiter } from "../../middleware/rate-limit.js";
import { validateBody } from "../../middleware/validate.js";
import {
  claimDecisionSchema,
  createClaimSchema,
  listClaimsQuerySchema,
} from "../../schemas/claim.schemas.js";
import { uuidParamSchema } from "../../schemas/report.schemas.js";
import {
  addClaimEvidence,
  decideClaim,
  getClaimById,
  getClaimEvidence,
  getClaimEvidenceAttachmentContent,
  listClaimsReceived,
  listMyClaims,
  submitClaim,
  withdrawClaim,
} from "../../services/claim.service.js";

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

export function createClaimsRouter(options?: { rateLimitMax?: number }) {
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
      files: env.MAX_EVIDENCE_FILES_PER_CLAIM,
    },
  });

  router.get("/mine", requireAuth, async (req, res, next) => {
    try {
      const parsed = listClaimsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid query parameters", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
        });
      }

      const claims = await listMyClaims(req.auth!.userId, parsed.data.status);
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

  router.get("/received", requireAuth, async (req, res, next) => {
    try {
      const parsed = listClaimsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid query parameters", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
        });
      }

      const claims = await listClaimsReceived(req.auth!.userId, parsed.data.status);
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

  router.post("/", requireAuth, writeLimiter, validateBody(createClaimSchema), async (req, res, next) => {
    try {
      const claim = await submitClaim(req.auth!.userId, req.body);
      const payload: ApiSuccessResponse<ClaimDetail> = {
        success: true,
        data: claim,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(201).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const claim = await getClaimById(id, req.auth!);
      const payload: ApiSuccessResponse<ClaimDetail> = {
        success: true,
        data: claim,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/evidence", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const evidence = await getClaimEvidence(id, req.auth!);
      const payload: ApiSuccessResponse<ClaimEvidencePayload> = {
        success: true,
        data: evidence,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/:id/evidence",
    requireAuth,
    writeLimiter,
    (req, res, next) => {
      upload.array("attachments", env.MAX_EVIDENCE_FILES_PER_CLAIM)(req, res, (err) => {
        if (err instanceof multer.MulterError) {
          next(new AppError(err.message, { statusCode: 400, code: "UPLOAD_ERROR" }));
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
        const attachments = await addClaimEvidence(
          id,
          req.auth!.userId,
          files.map((file) => ({ buffer: file.buffer, size: file.size })),
        );
        const payload: ApiSuccessResponse<ClaimEvidenceAttachment[]> = {
          success: true,
          data: attachments,
          ...(req.requestId ? { requestId: req.requestId } : {}),
        };
        res.status(201).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/:id/evidence/:attachmentId", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const attachmentId = validateUuid(String(req.params.attachmentId ?? ""));
      const { buffer, mimeType } = await getClaimEvidenceAttachmentContent(
        id,
        attachmentId,
        req.auth!,
      );

      res.setHeader("Content-Type", mimeType);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", "inline");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("Cache-Control", "private, no-store");
      res.status(200).send(buffer);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/withdraw", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const claim = await withdrawClaim(id, req.auth!.userId);
      const payload: ApiSuccessResponse<ClaimDetail> = {
        success: true,
        data: claim,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/:id/decision",
    requireAuth,
    validateBody(claimDecisionSchema),
    async (req, res, next) => {
      try {
        const id = validateUuid(String(req.params.id ?? ""));
        const claim = await decideClaim(id, req.auth!, req.body);
        const payload: ApiSuccessResponse<ClaimDetail> = {
          success: true,
          data: claim,
          ...(req.requestId ? { requestId: req.requestId } : {}),
        };
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
