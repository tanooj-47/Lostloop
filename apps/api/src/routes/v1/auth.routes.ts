import { Router } from "express";
import type { ApiSuccessResponse, AuthSessionData, MessageResponse, UserProfile } from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../errors/app-error.js";
import { requireAuth } from "../../middleware/auth.js";
import {
  clearRefreshCookie,
  issueCsrfCookie,
  REFRESH_COOKIE_NAME,
  requireCsrf,
  setRefreshCookie,
} from "../../middleware/csrf.js";
import { createAuthRateLimiter } from "../../middleware/rate-limit.js";
import { validateBody } from "../../middleware/validate.js";
import {
  emailOnlySchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from "../../schemas/auth.schemas.js";
import {
  loginUser,
  logoutAllSessions,
  logoutSession,
  refreshSession,
  registerUser,
  requestPasswordReset,
  resendVerificationEmail,
  resetPassword,
  verifyEmail,
} from "../../services/auth.service.js";

export function createAuthRouter(options?: { rateLimitMax?: number }) {
  const router = Router();
  const env = getEnv();
  const authLimiter = createAuthRateLimiter({
    max: options?.rateLimitMax ?? env.AUTH_RATE_LIMIT_MAX,
    windowMs: 15 * 60 * 1000,
  });

  router.get("/csrf", (req, res) => {
    const csrfToken = issueCsrfCookie(res);
    const payload: ApiSuccessResponse<{ csrfToken: string }> = {
      success: true,
      data: { csrfToken },
      ...(req.requestId ? { requestId: req.requestId } : {}),
    };
    res.status(200).json(payload);
  });

  router.post("/register", authLimiter, validateBody(registerSchema), async (req, res, next) => {
    try {
      const user = await registerUser(req.body);
      const payload: ApiSuccessResponse<{ user: UserProfile; message: string }> = {
        success: true,
        data: {
          user,
          message: "Registration successful. Please check your email to verify your account.",
        },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(201).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post("/verify-email", validateBody(verifyEmailSchema), async (req, res, next) => {
    try {
      await verifyEmail(req.body.token);
      const payload: ApiSuccessResponse<MessageResponse> = {
        success: true,
        data: { message: "Email address verified successfully. You can now sign in." },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/resend-verification",
    authLimiter,
    validateBody(emailOnlySchema),
    async (req, res, next) => {
      try {
        await resendVerificationEmail(req.body.email);
        const payload: ApiSuccessResponse<MessageResponse> = {
          success: true,
          data: {
            message:
              "If an unverified account exists for this email, a new verification link has been sent.",
          },
          ...(req.requestId ? { requestId: req.requestId } : {}),
        };
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post("/login", authLimiter, validateBody(loginSchema), async (req, res, next) => {
    try {
      const result = await loginUser({
        email: req.body.email,
        password: req.body.password,
        userAgent: req.header("user-agent"),
        ipAddress: req.ip,
      });

      setRefreshCookie(res, result.refreshToken);
      issueCsrfCookie(res);

      const payload: ApiSuccessResponse<AuthSessionData> = {
        success: true,
        data: {
          accessToken: result.accessToken,
          expiresInSeconds: result.expiresInSeconds,
          user: result.user,
        },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post("/refresh", requireCsrf, async (req, res, next) => {
    try {
      const rawRefreshToken =
        typeof req.cookies?.[REFRESH_COOKIE_NAME] === "string"
          ? req.cookies[REFRESH_COOKIE_NAME]
          : undefined;

      if (!rawRefreshToken) {
        clearRefreshCookie(res);
        throw new AppError("Refresh token missing", {
          statusCode: 401,
          code: "MISSING_REFRESH_TOKEN",
        });
      }

      const result = await refreshSession({
        rawRefreshToken,
        userAgent: req.header("user-agent"),
        ipAddress: req.ip,
      });

      setRefreshCookie(res, result.refreshToken);
      issueCsrfCookie(res);

      const payload: ApiSuccessResponse<AuthSessionData> = {
        success: true,
        data: {
          accessToken: result.accessToken,
          expiresInSeconds: result.expiresInSeconds,
          user: result.user,
        },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 401) {
        clearRefreshCookie(res);
      }
      next(err);
    }
  });

  router.post("/logout", requireCsrf, async (req, res, next) => {
    try {
      const rawRefreshToken =
        typeof req.cookies?.[REFRESH_COOKIE_NAME] === "string"
          ? req.cookies[REFRESH_COOKIE_NAME]
          : undefined;

      await logoutSession(rawRefreshToken);
      clearRefreshCookie(res);

      const payload: ApiSuccessResponse<MessageResponse> = {
        success: true,
        data: { message: "Logged out successfully." },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post("/logout-all", requireAuth, requireCsrf, async (req, res, next) => {
    try {
      await logoutAllSessions(req.auth!.userId);
      clearRefreshCookie(res);

      const payload: ApiSuccessResponse<MessageResponse> = {
        success: true,
        data: { message: "Logged out from all active sessions." },
        ...(req.requestId ? { requestId: req.requestId } : {}),
      };
      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/forgot-password",
    authLimiter,
    validateBody(emailOnlySchema),
    async (req, res, next) => {
      try {
        await requestPasswordReset(req.body.email);
        const payload: ApiSuccessResponse<MessageResponse> = {
          success: true,
          data: {
            message:
              "If an account exists for that email, a password reset link has been sent.",
          },
          ...(req.requestId ? { requestId: req.requestId } : {}),
        };
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/reset-password",
    authLimiter,
    validateBody(resetPasswordSchema),
    async (req, res, next) => {
      try {
        await resetPassword({
          rawToken: req.body.token,
          newPassword: req.body.newPassword,
        });
        clearRefreshCookie(res);

        const payload: ApiSuccessResponse<MessageResponse> = {
          success: true,
          data: {
            message: "Password reset successful. Please sign in with your new password.",
          },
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
