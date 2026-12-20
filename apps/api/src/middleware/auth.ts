import type { NextFunction, Request, Response } from "express";
import type { UserRole } from "@lostloop/shared";
import { getPool } from "../db/pool.js";
import { AppError } from "../errors/app-error.js";
import { verifyAccessToken } from "../utils/crypto.js";

export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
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
      role: UserRole;
      is_active: boolean;
      last_activity_at: Date | null;
    }>("SELECT id, role, is_active, last_activity_at FROM users WHERE id = $1", [payload.sub]);

    const user = result.rows[0];
    if (!user || !user.is_active) {
      next(
        new AppError("Account is inactive or no longer exists", {
          statusCode: 401,
          code: "UNAUTHORIZED",
        }),
      );
      return;
    }

    const reqPath = req.originalUrl || req.path || "";
    const isBackgroundPolling =
      req.method === "GET" &&
      (reqPath.startsWith("/api/v1/notifications") || reqPath.startsWith("/api/v1/health"));
    if (
      !isBackgroundPolling &&
      (!user.last_activity_at ||
        Date.now() - user.last_activity_at.getTime() >= 5 * 60 * 1000)
    ) {
      await pool.query(
        `UPDATE users
         SET last_activity_at = NOW()
         WHERE id = $1
           AND (last_activity_at IS NULL OR last_activity_at < NOW() - INTERVAL '5 minutes')`,
        [user.id],
      );
    }

    req.auth = {
      userId: user.id,
      role: user.role,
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
    const result = await pool.query<{ id: string; role: UserRole; is_active: boolean }>(
      "SELECT id, role, is_active FROM users WHERE id = $1",
      [payload.sub],
    );
    const user = result.rows[0];
    if (user && user.is_active) {
      req.auth = { userId: user.id, role: user.role };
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
