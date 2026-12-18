import { Router } from "express";
import type { ApiSuccessResponse, HealthReport } from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { checkRedisHealth } from "../../config/redis.js";
import { checkDatabaseHealth } from "../../db/pool.js";

export const healthRouter = Router();

healthRouter.get("/", async (req, res, next) => {
  try {
    const env = getEnv();
    const [dbHealth, redisHealth] = await Promise.all([
      checkDatabaseHealth(),
      checkRedisHealth(),
    ]);
    const allExtensionsReady = dbHealth.extensions.vector && dbHealth.extensions.postgis;
    const isHealthy = dbHealth.connected && allExtensionsReady && redisHealth.connected;

    const report: HealthReport = {
      status: isHealthy ? "ok" : "degraded",
      service: "lostloop-api",
      version: "0.1.0",
      environment: env.NODE_ENV,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      checks: {
        database: {
          status: dbHealth.connected ? "up" : "down",
          latencyMs: dbHealth.latencyMs,
          extensions: dbHealth.extensions,
          ...(dbHealth.error ? { details: dbHealth.error } : {}),
        },
        redis: {
          status: redisHealth.connected ? "up" : "down",
          latencyMs: redisHealth.latencyMs,
          ...(redisHealth.error ? { details: redisHealth.error } : {}),
        },
      },
    };

    const payload: ApiSuccessResponse<HealthReport> = {
      success: true,
      data: report,
      ...(req.requestId ? { requestId: req.requestId } : {}),
    };

    res.status(isHealthy ? 200 : 503).json(payload);
  } catch (err) {
    next(err);
  }
});
