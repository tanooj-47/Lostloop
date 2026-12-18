import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middleware/auth.js";
import { requireCsrf } from "../../middleware/csrf.js";
import {
  deleteNotification,
  getNotificationPreferences,
  getUnreadNotificationCount,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationPreferences,
} from "../../services/notifications/notification.service.js";
import { AppError } from "../../errors/app-error.js";

const listQuerySchema = z.object({
  unreadOnly: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
});

const uuidParamSchema = z.object({
  id: z.string().uuid("Invalid notification ID"),
});

const updatePreferencesSchema = z
  .object({
    inAppEnabled: z.boolean().optional(),
    emailEnabled: z.boolean().optional(),
    matchEmailEnabled: z.boolean().optional(),
    claimEmailEnabled: z.boolean().optional(),
  })
  .refine(
    (data) =>
      data.inAppEnabled !== undefined ||
      data.emailEnabled !== undefined ||
      data.matchEmailEnabled !== undefined ||
      data.claimEmailEnabled !== undefined,
    { message: "At least one preference field must be provided" },
  );

export function createNotificationsRouter(): Router {
  const router = Router();

  router.use(requireAuth);

  router.get("/", async (req, res, next) => {
    try {
      const parsed = listQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError("Invalid notification query parameters", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
          details: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        });
      }

      const data = await listUserNotifications(req.auth!.userId, parsed.data);
      res.status(200).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  });

  router.get("/unread-count", async (req, res, next) => {
    try {
      const unreadCount = await getUnreadNotificationCount(req.auth!.userId);
      res.status(200).json({ success: true, data: { unreadCount } });
    } catch (err) {
      next(err);
    }
  });

  router.get("/preferences", async (req, res, next) => {
    try {
      const preferences = await getNotificationPreferences(req.auth!.userId);
      res.status(200).json({ success: true, data: preferences });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/preferences", requireCsrf, async (req, res, next) => {
    try {
      const parsed = updatePreferencesSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError("Invalid notification preferences payload", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
          details: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        });
      }

      const preferences = await updateNotificationPreferences(req.auth!.userId, parsed.data);
      res.status(200).json({ success: true, data: preferences });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/read-all", requireCsrf, async (req, res, next) => {
    try {
      const result = await markAllNotificationsRead(req.auth!.userId);
      res.status(200).json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/:id/read", requireCsrf, async (req, res, next) => {
    try {
      const parsed = uuidParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new AppError("Invalid notification ID", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
        });
      }

      const notification = await markNotificationRead(parsed.data.id, req.auth!.userId);
      res.status(200).json({ success: true, data: notification });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id", requireCsrf, async (req, res, next) => {
    try {
      const parsed = uuidParamSchema.safeParse(req.params);
      if (!parsed.success) {
        throw new AppError("Invalid notification ID", {
          statusCode: 400,
          code: "VALIDATION_ERROR",
        });
      }

      await deleteNotification(parsed.data.id, req.auth!.userId);
      res.status(200).json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
