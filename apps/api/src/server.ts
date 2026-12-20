import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { logger } from "./config/logger.js";
import { closeRedis } from "./config/redis.js";
import { closePool } from "./db/pool.js";
import { flushPendingActivityUpdates } from "./middleware/auth.js";
import { closeMatchingQueue, startMatchingWorker } from "./services/matching/queue.js";
import { closeNotificationQueue, startNotificationWorker } from "./services/notifications/queue.js";
import { closeDetectionWorker, startDetectionWorker } from "./services/admin/detection-queue.service.js";

const env = getEnv();
const app = createApp();

if (env.RUN_WORKERS_IN_API) {
  startMatchingWorker();
  startNotificationWorker();
  startDetectionWorker();
}

const server = app.listen(env.API_PORT, env.API_HOST, () => {
  logger.info(
    {
      host: env.API_HOST,
      port: env.API_PORT,
      env: env.NODE_ENV,
      inProcessWorkers: env.RUN_WORKERS_IN_API,
    },
    "LostLoop API server listening",
  );
});
server.requestTimeout = env.API_REQUEST_TIMEOUT_MS;
server.headersTimeout = Math.min(env.API_REQUEST_TIMEOUT_MS + 5_000, 65_000);

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.info({ signal }, "Graceful shutdown initiated");

  server.close(async (serverErr) => {
    if (serverErr) {
      logger.error({ err: serverErr }, "Error closing HTTP server");
    }

    try {
      await Promise.all([
        closeMatchingQueue(),
        closeNotificationQueue(),
        closeDetectionWorker(),
        flushPendingActivityUpdates(),
      ]);
      await Promise.all([closePool(), closeRedis()]);
      logger.info("PostgreSQL pool, Redis client, and matching worker closed");
      process.exit(serverErr ? 1 : 0);
    } catch (poolErr) {
      logger.error({ err: poolErr }, "Error closing infrastructure connections");
      process.exit(1);
    }
  });

  setTimeout(() => {
    logger.error("Forced shutdown after timeout");
    process.exit(1);
  }, 10_000).unref();
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
