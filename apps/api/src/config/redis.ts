import { Redis } from "ioredis";
import { getEnv } from "./env.js";
import { logger } from "./logger.js";

let redisClient: Redis | null = null;

export function getRedisClient(): Redis {
  if (!redisClient) {
    const env = getEnv();
    redisClient = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      connectTimeout: 3_000,
      commandTimeout: 3_000,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      retryStrategy: () => null,
    });

    redisClient.on("error", (err) => {
      logger.error({ err }, "Redis client error");
    });
  }

  return redisClient;
}

export interface RedisHealth {
  connected: boolean;
  latencyMs: number;
  error?: string;
}

export async function checkRedisHealth(): Promise<RedisHealth> {
  const startedAt = performance.now();
  const client = getRedisClient();

  try {
    if (client.status === "wait" || client.status === "end" || client.status === "close") {
      await client.connect();
    }

    const pong = await client.ping();
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;

    return {
      connected: pong === "PONG",
      latencyMs,
      ...(pong !== "PONG" ? { error: `Unexpected PING response: ${pong}` } : {}),
    };
  } catch (err) {
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return {
      connected: false,
      latencyMs,
      error: err instanceof Error ? err.message : "Redis connection failed",
    };
  }
}

export async function closeRedis(): Promise<void> {
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      redisClient.disconnect();
    } finally {
      redisClient = null;
    }
  }
}
