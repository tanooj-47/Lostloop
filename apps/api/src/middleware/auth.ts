import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "@lostloop/shared";
import { logger } from "../config/logger.js";
import { getPool } from "../db/pool.js";
import { AppError } from "../errors/app-error.js";
import { assertAccountEligible, isAccountEligible } from "../utils/account-eligibility.js";
import { verifyAccessToken } from "../utils/crypto.js";
import { isDemoStaffAccount } from "../utils/demo-isolation.js";

const pendingActivityUpdates = new Set<Promise<void>>();

export async function flushPendingActivityUpdates(): Promise<void> {
  if (pendingActivityUpdates.size === 0) {
    return;
  }
  await Promise.allSettled([...pendingActivityUpdates]);
}

function isExcludedActivityRequest(req: Request): boolean {
  if (req.method !== "GET") {
    return false;
  }
  const reqPath = req.originalUrl || req.path || "";
  return (
    reqPath.startsWith("/api/v1/notifications") ||
    reqPath.startsWith("/api/v1/health") ||
    reqPath === "/health" ||
    reqPath.startsWith("/api/v1/admin/suspicious-activity/status")
  );
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.header("authorization");
  if (!header || !header.startsWith("Bearer ")) {
    next(
      new AppError("Authentication required", {
        statusCode: 401,
        code: "UNAUTHORIZED",
      }),
    );
    return;
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    next(
      new AppError("Authentication required", {
        statusCode: 401,
        code: "UNAUTHORIZED",
      }),
    );
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    const pool = getPool();
    const result = await pool.query<{
      id: string;
      email: string;
      role: UserRole;
      is_active: boolean;
      is_suspended: boolean;
      suspended_until: Date | null;
      last_activity_at: Date | null;
      db_now: Date;
    }>(
      `SELECT id, email, role, is_active, is_suspended, suspended_until, last_activity_at, NOW() AS db_now
       FROM users
       WHERE id = $1`,
      [payload.sub],
    );

    const user = result.rows[0];
    try {
      assertAccountEligible(user, "session");
    } catch (eligErr) {
      next(eligErr);
      return;
    }
    if (!user) {
      next(
        new AppError("Account is inactive or no longer exists", {
          statusCode: 401,
          code: "UNAUTHORIZED",
        }),
      );
      return;
    }

    if (
      !isExcludedActivityRequest(req) &&
      (!user.last_activity_at ||
        user.db_now.getTime() - user.last_activity_at.getTime() >= 5 * 60 * 1000)
    ) {
      res.once("finish", () => {
        if (!res.writableFinished || res.statusCode < 200 || res.statusCode >= 400) {
          return;
        }
        const updatePromise = pool
          .query(
            `UPDATE users
             SET last_activity_at = GREATEST(COALESCE(last_activity_at, '-infinity'::timestamptz), NOW())
             WHERE id = $1
               AND is_active = TRUE
               AND (is_suspended = FALSE OR (suspended_until IS NOT NULL AND suspended_until <= NOW()))
               AND (last_activity_at IS NULL OR last_activity_at < NOW() - INTERVAL '5 minutes')`,
            [user.id],
          )
          .then(() => undefined)
          .catch((err) => {
            logger.warn({ err, userId: user.id }, "Failed to update user last_activity_at");
          })
          .finally(() => {
            pendingActivityUpdates.delete(updatePromise);
          });
        pendingActivityUpdates.add(updatePromise);
      });
    }

    req.auth = {
      userId: user.id,
      role: user.role,
      isDemoStaff: isDemoStaffAccount(user.id, user.email),
    };
    next();
  } catch {
    next(
      new AppError("Invalid or expired access token", {
        statusCode: 401,
        code: "INVALID_ACCESS_TOKEN",
      }),
    );
  }
}

export async function optionalAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.header("authorization");
  if (!header || !header.startsWith("Bearer ")) {
    next();
    return;
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    next();
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    const pool = getPool();
    const result = await pool.query<{
      id: string;
      email: string;
      role: UserRole;
      is_active: boolean;
      is_suspended: boolean;
      suspended_until: Date | null;
      db_now: Date;
    }>(
      `SELECT id, email, role, is_active, is_suspended, suspended_until, NOW() AS db_now
       FROM users
       WHERE id = $1`,
      [payload.sub],
    );
    const user = result.rows[0];
    if (user && isAccountEligible(user)) {
      req.auth = {
        userId: user.id,
        role: user.role,
        isDemoStaff: isDemoStaffAccount(user.id, user.email),
      };
    }
  } catch {
    // Public route: ignore invalid optional token
  }
  next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(
        new AppError("Authentication required", {
          statusCode: 401,
          code: "UNAUTHORIZED",
        }),
      );
      return;
    }

    if (!allowedRoles.includes(req.auth.role)) {
      next(
        new AppError("You do not have permission to perform this action", {
          statusCode: 403,
          code: "FORBIDDEN",
        }),
      );
      return;
    }

    next();
  };
}
