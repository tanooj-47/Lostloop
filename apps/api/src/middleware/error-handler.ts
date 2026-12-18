import type { NextFunction, Request, Response } from "express";
import type { ApiErrorResponse } from "@lostloop/shared";
import { AppError } from "../errors/app-error.js";
import { logger } from "../config/logger.js";

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(
    new AppError(`Route not found: ${req.method} ${req.originalUrl}`, {
      statusCode: 404,
      code: "NOT_FOUND",
    }),
  );
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const requestId = req.requestId;

  if (err instanceof AppError) {
    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
        ...(requestId ? { requestId } : {}),
      },
    };
    res.status(err.statusCode).json(body);
    return;
  }

  logger.error({ err, requestId, path: req.originalUrl }, "Unhandled server error");

  const body: ApiErrorResponse = {
    success: false,
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected error occurred",
      ...(requestId ? { requestId } : {}),
    },
  };
  res.status(500).json(body);
}
