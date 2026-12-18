import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { requireCsrf } from "../../middleware/csrf.js";
import {
  cancelHandover,
  confirmHandover,
  disputeHandover,
  getHandoverById,
  listDisputedHandoversForModerator,
  listUserHandovers,
  resolveDisputedHandover,
} from "../../services/handover.service.js";

const uuidParamSchema = z.object({
  id: z.string().uuid("Invalid handover ID"),
});

const listMineQuerySchema = z.object({
  status: z
    .enum(["PENDING_HANDOVER", "CONFIRMED", "DISPUTED", "CANCELLED", "RESOLVED"])
    .optional(),
});

const confirmBodySchema = z
  .object({
    role: z.enum(["FINDER", "CLAIMANT"]).optional(),
    handoverNotes: z.string().trim().max(500).optional().nullable(),
    proposedHandoverAt: z.string().datetime().optional().nullable(),
  })
  .optional();

const disputeBodySchema = z.object({
  reason: z.string().trim().min(5, "Dispute reason must be at least 5 characters").max(500),
});

const resolveBodySchema = z.object({
  outcome: z.enum(["COMPLETED", "CANCELLED"]),
  resolutionNotes: z.string().trim().max(1000).optional().nullable(),
});

function validationError(message: string, err: z.ZodError): AppError {
  return new AppError(message, {
    statusCode: 400,
    code: "VALIDATION_ERROR",
    details: err.issues.map((i) => ({ field: i.path.join("."), message: i.message })),
  });
}

export function createHandoversRouter(): Router {
  const router = Router();

  router.use(requireAuth);

  router.get("/mine", async (req, res, next) => {
    try {
      const parsed = listMineQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw validationError("Invalid handover filter", parsed.error);
      }
      const items = await listUserHandovers(req.auth!.userId, parsed.data);
      res.status(200).json({ success: true, data: items });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/moderation/disputes",
    requireRole("MODERATOR", "ADMIN"),
    async (req, res, next) => {
      try {
        const items = await listDisputedHandoversForModerator(req.auth!);
        res.status(200).json({ success: true, data: items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/:id", async (req, res, next) => {
    try {
      const parsed = uuidParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw validationError("Invalid handover ID", parsed.error);
      }
      const item = await getHandoverById(parsed.data.id, req.auth!);
      res.status(200).json({ success: true, data: item });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/confirm", requireCsrf, async (req, res, next) => {
    try {
      const paramParsed = uuidParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw validationError("Invalid handover ID", paramParsed.error);
      }
      const bodyParsed = confirmBodySchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw validationError("Invalid confirmation payload", bodyParsed.error);
      }
      const item = await confirmHandover(paramParsed.data.id, req.auth!.userId, bodyParsed.data);
      res.status(200).json({ success: true, data: item });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/dispute", requireCsrf, async (req, res, next) => {
    try {
      const paramParsed = uuidParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw validationError("Invalid handover ID", paramParsed.error);
      }
      const bodyParsed = disputeBodySchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw validationError("Invalid dispute payload", bodyParsed.error);
      }
      const item = await disputeHandover(
        paramParsed.data.id,
        req.auth!.userId,
        bodyParsed.data.reason,
      );
      res.status(200).json({ success: true, data: item });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/cancel", requireCsrf, async (req, res, next) => {
    try {
      const paramParsed = uuidParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw validationError("Invalid handover ID", paramParsed.error);
      }
      const item = await cancelHandover(paramParsed.data.id, req.auth!.userId);
      res.status(200).json({ success: true, data: item });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    "/:id/resolve",
    requireCsrf,
    requireRole("MODERATOR", "ADMIN"),
    async (req, res, next) => {
      try {
        const paramParsed = uuidParamSchema.safeParse(req.params);
        if (!paramParsed.success) {
          throw validationError("Invalid handover ID", paramParsed.error);
        }
        const bodyParsed = resolveBodySchema.safeParse(req.body);
        if (!bodyParsed.success) {
          throw validationError("Invalid resolution payload", bodyParsed.error);
        }
        const item = await resolveDisputedHandover(
          paramParsed.data.id,
          req.auth!,
          bodyParsed.data,
        );
        res.status(200).json({ success: true, data: item });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
