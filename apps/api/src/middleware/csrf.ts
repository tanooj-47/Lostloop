import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { getEnv } from "../config/env.js";
import { AppError } from "../errors/app-error.js";
import { generateOpaqueToken } from "../utils/crypto.js";

export const REFRESH_COOKIE_NAME = "lostloop_refresh_token";
export const CSRF_COOKIE_NAME = "lostloop_csrf_token";
export const HAS_SESSION_COOKIE_NAME = "lostloop_has_session";

export function setRefreshCookie(res: Response, rawToken: string): void {
  const env = getEnv();
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/api/v1/auth",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
  res.cookie(HAS_SESSION_COOKIE_NAME, "1", {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
}

export function clearRefreshCookie(res: Response): void {
  const env = getEnv();
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/api/v1/auth",
  });
  res.clearCookie(HAS_SESSION_COOKIE_NAME, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/",
  });
}

export function issueCsrfCookie(res: Response): string {
  const env = getEnv();
  const token = generateOpaqueToken();
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAMESITE,
    path: "/",
    maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
  });
  return token;
}

export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  const env = getEnv();
  const allowedOrigins = env.CORS_ORIGIN.split(",").map((origin) => origin.trim());
  const origin = req.header("origin");

  if (origin && !allowedOrigins.includes(origin)) {
    next(
      new AppError("Cross-origin request rejected", {
        statusCode: 403,
        code: "CSRF_ORIGIN_INVALID",
      }),
    );
    return;
  }

  const cookieToken =
    typeof req.cookies?.[CSRF_COOKIE_NAME] === "string"
      ? req.cookies[CSRF_COOKIE_NAME]
      : undefined;
  const headerToken = req.header("x-csrf-token");

  if (!cookieToken || !headerToken) {
    next(
      new AppError("Missing CSRF token", {
        statusCode: 403,
        code: "CSRF_INVALID",
      }),
    );
    return;
  }

  const cookieBuf = Buffer.from(cookieToken, "utf8");
  const headerBuf = Buffer.from(headerToken, "utf8");

  if (cookieBuf.length !== headerBuf.length || !crypto.timingSafeEqual(cookieBuf, headerBuf)) {
    next(
      new AppError("Invalid CSRF token", {
        statusCode: 403,
        code: "CSRF_INVALID",
      }),
    );
    return;
  }

  next();
}
