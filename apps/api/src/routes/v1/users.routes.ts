import { Router } from "express";
import type { ApiSuccessResponse, UserProfile } from "@lostloop/shared";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { validateBody } from "../../middleware/validate.js";
import { updateProfileSchema } from "../../schemas/auth.schemas.js";
import { getUserProfileById, updateUserProfile } from "../../services/auth.service.js";

export const usersRouter = Router();

usersRouter.get("/me", requireAuth, async (req, res, next) => {
  try {
    const profile = await getUserProfileById(req.auth!.userId);
    const payload: ApiSuccessResponse<UserProfile> = {
      success: true,
      data: profile,
      ...(req.requestId ? { requestId: req.requestId } : {}),
    };
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
});

usersRouter.patch("/me", requireAuth, validateBody(updateProfileSchema), async (req, res, next) => {
  try {
    const profile = await updateUserProfile(req.auth!.userId, req.body);
    const payload: ApiSuccessResponse<UserProfile> = {
      success: true,
      data: profile,
      ...(req.requestId ? { requestId: req.requestId } : {}),
    };
    res.status(200).json(payload);
  } catch (err) {
    next(err);
  }
});

usersRouter.get(
  "/roles/moderator",
  requireAuth,
  requireRole("MODERATOR", "ADMIN"),
  (req, res) => {
    const payload: ApiSuccessResponse<{ authorized: true; role: string }> = {
      success: true,
      data: { authorized: true, role: req.auth!.role },
      ...(req.requestId ? { requestId: req.requestId } : {}),
    };
    res.status(200).json(payload);
  },
);

usersRouter.get("/roles/admin", requireAuth, requireRole("ADMIN"), (req, res) => {
  const payload: ApiSuccessResponse<{ authorized: true; role: string }> = {
    success: true,
    data: { authorized: true, role: req.auth!.role },
    ...(req.requestId ? { requestId: req.requestId } : {}),
  };
  res.status(200).json(payload);
});
