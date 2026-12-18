import rateLimit from "express-rate-limit";
import type { ApiErrorResponse } from "@lostloop/shared";

export function createAuthRateLimiter(options?: { max?: number; windowMs?: number }) {
  return rateLimit({
    windowMs: options?.windowMs ?? 15 * 60 * 1000,
    max: options?.max ?? 20,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Please try again later.",
          ...(req.requestId ? { requestId: req.requestId } : {}),
        },
      };
      res.status(429).json(body);
    },
  });
}
