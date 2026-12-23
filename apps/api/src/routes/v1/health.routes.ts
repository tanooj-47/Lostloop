import fs from "node:fs/promises";
import path from "node:path";
import { Router, type Request, type Response, type NextFunction } from "express";
import type { ApiSuccessResponse, DependencyCheck, HealthReport } from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { checkRedisHealth, type RedisHealth } from "../../config/redis.js";
import { checkDatabaseHealth } from "../../db/pool.js";
import { S3StorageProvider } from "../../services/storage/s3-storage-provider.js";

export const healthRouter = Router();

async function checkStorageHealth(uploadDir: string): Promise<DependencyCheck> {
  const startedAt = performance.now();
  try {
    const env = getEnv();
    if (env.STORAGE_PROVIDER === "s3") {
      await new S3StorageProvider({ prefix: "reports" }).checkHealth();
      return {
        status: "up",
        latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      };
    }
    const resolved = path.resolve(uploadDir);
    await fs.mkdir(resolved, { recursive: true });
    await fs.access(resolved, fs.constants.R_OK | fs.constants.W_OK);
    return {
      status: "up",
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  } catch (err) {
    return {
      status: "down",
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      details: err instanceof Error ? err.message : "Storage check failed",
    };
  }
}

async function checkAiHealth(
  aiProvider: string,
  aiUrl: string,
  hasCfCreds: boolean,
): Promise<DependencyCheck & { modelsLoaded?: boolean }> {
  if (aiProvider === "cloudflare_workers_ai") {
    return {
      status: hasCfCreds ? "up" : "down",
      latencyMs: 0,
      modelsLoaded: hasCfCreds,
    };
  }
  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(`${aiUrl.replace(/\/$/, "")}/health`, {
      signal: controller.signal,
    });
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    if (!res.ok) {
      return { status: "down", latencyMs, modelsLoaded: false };
    }
    const json = (await res.json()) as {
      status?: string;
      capabilities?: { models_loaded?: string };
    };
    const modelsLoaded = json.capabilities?.models_loaded === "true";
    return {
      status: json.status === "ok" ? "up" : "down",
      latencyMs,
      modelsLoaded,
    };
  } catch {
    return {
      status: "down",
      latencyMs: Math.round((performance.now() - startedAt) * 100) / 100,
      modelsLoaded: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

healthRouter.get("/live", (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      status: "ok",
      service: "lostloop-api",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    },
    ...(req.requestId ? { requestId: req.requestId } : {}),
  });
});

function checkEmailHealth(
  emailProvider: string,
  resendApiKey: string,
): DependencyCheck & { configured?: boolean; mode?: string } {
  if (emailProvider === "deferred") {
    return {
      status: "down",
      configured: false,
      mode: "deferred",
      details: "Email delivery is deferred (not configured)",
    };
  }
  if (emailProvider === "resend") {
    const configured = Boolean(resendApiKey.trim());
    return {
      status: configured ? "up" : "down",
      configured,
      mode: "resend",
      ...(!configured ? { details: "RESEND_API_KEY is missing" } : {}),
    };
  }
  return {
    status: "up",
    configured: true,
    mode: emailProvider,
  };
}

async function handleReadiness(req: Request, res: Response, next: NextFunction) {
  try {
    const env = getEnv();
    const isProd = env.NODE_ENV === "production";
    const [dbHealth, redisHealth, storageHealth, aiHealth] = await Promise.all([
      checkDatabaseHealth(),
      env.QUEUE_DRIVER === "pg"
        ? Promise.resolve<RedisHealth>({ connected: true, latencyMs: 0 })
        : checkRedisHealth(),
      checkStorageHealth(env.UPLOAD_DIR),
      env.NODE_ENV === "test"
        ? Promise.resolve({ status: "unknown" as const, modelsLoaded: false })
        : checkAiHealth(
            env.AI_PROVIDER,
            env.AI_SERVICE_URL,
            Boolean(env.CLOUDFLARE_ACCOUNT_ID.trim() && env.CLOUDFLARE_API_TOKEN.trim()),
          ),
    ]);
    const allExtensionsReady = dbHealth.extensions.vector && dbHealth.extensions.postgis;
    const isHealthy =
      dbHealth.connected &&
      allExtensionsReady &&
      redisHealth.connected &&
      storageHealth.status === "up";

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
          ...(!isProd && dbHealth.error ? { details: dbHealth.error } : {}),
        },
        redis: {
          status: redisHealth.connected ? "up" : "down",
          latencyMs: redisHealth.latencyMs,
          ...(!isProd && redisHealth.error ? { details: redisHealth.error } : {}),
        },
        storage: {
          status: storageHealth.status,
          latencyMs: storageHealth.latencyMs,
          ...(!isProd && storageHealth.details ? { details: storageHealth.details } : {}),
        },
        ai: aiHealth,
        email: checkEmailHealth(env.EMAIL_PROVIDER, env.RESEND_API_KEY),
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
}

healthRouter.get("/", handleReadiness);
healthRouter.get("/ready", handleReadiness);
