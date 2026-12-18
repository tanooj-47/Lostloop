import { Router } from "express";
import { z } from "zod";
import type { ApiSuccessResponse, MatchItem, PaginatedMatches } from "@lostloop/shared";
import { AppError } from "../../errors/app-error.js";
import { requireAuth } from "../../middleware/auth.js";
import { uuidParamSchema } from "../../schemas/report.schemas.js";
import {
  getMatchById,
  listUserMatches,
  updateMatchStatus,
} from "../../services/matching/matching.service.js";

const listMatchesQuerySchema = z.object({
  status: z.enum(["SUGGESTED", "VIEWED", "DISMISSED", "CLAIM_SUBMITTED", "RESOLVED"]).optional(),
  sort: z.enum(["relevance", "newest"]).default("relevance"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

function validateUuid(raw: string): string {
  const parsed = uuidParamSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError("Invalid match ID", { statusCode: 400, code: "INVALID_ID" });
  }
  return parsed.data;
}

export function createMatchesRouter() {
  const router = Router();

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const parsed = listMatchesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid query parameters", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
        });
      }

      const data = await listUserMatches(req.auth!.userId, parsed.data);
      const payload: ApiSuccessResponse<PaginatedMatches> = {
        success: true,
        data,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const match = await getMatchById(id, req.auth!);
      const payload: ApiSuccessResponse<MatchItem> = {
        success: true,
        data: match,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/viewed", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const match = await updateMatchStatus(id, req.auth!, "VIEWED");
      const payload: ApiSuccessResponse<MatchItem> = {
        success: true,
        data: match,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/dismiss", requireAuth, async (req, res, next) => {
    try {
      const id = validateUuid(String(req.params.id ?? ""));
      const match = await updateMatchStatus(id, req.auth!, "DISMISSED");
      const payload: ApiSuccessResponse<MatchItem> = {
        success: true,
        data: match,
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
