import { getEnv } from "./config/env.js";
import { logger } from "./config/logger.js";
import { closeRedis } from "./config/redis.js";
import { closePool } from "./db/pool.js";
import { closeDetectionWorker, startDetectionWorker } from "./services/admin/detection-queue.service.js";
import { closeMatchingQueue, startMatchingWorker } from "./services/matching/queue.js";
import { closeNotificationQueue, startNotificationWorker } from "./services/notifications/queue.js";

const env = getEnv();

startMatchingWorker();
startNotificationWorker();
startDetectionWorker();

logger.info(
  { env: env.NODE_ENV, pid: process.pid },
  "LostLoop standalone worker process started (matching, notifications, detection)",
);

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.info({ signal }, "Worker graceful shutdown initiated");

  try {
    await Promise.all([
      closeMatchingQueue(),
      closeNotificationQueue(),
      closeDetectionWorker(),
    ]);
    await Promise.all([closePool(), closeRedis()]);
    logger.info("Worker queues, PostgreSQL pool, and Redis client closed");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error shutting down standalone worker");
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
