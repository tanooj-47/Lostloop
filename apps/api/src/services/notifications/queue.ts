import { Queue, Worker } from "bullmq";
import { getEnv } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { listPendingOutboxIds, processOutboxEvent } from "./notification.service.js";

const QUEUE_NAME = "lostloop-notifications";

interface NotificationJobData {
  outboxId: string;
}

let notificationQueue: Queue<NotificationJobData> | null = null;
let notificationWorker: Worker<NotificationJobData> | null = null;
let recoveryTimer: NodeJS.Timeout | null = null;

function getRedisConnectionOptions() {
  const url = new URL(getEnv().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    maxRetriesPerRequest: null,
  };
}

export function startNotificationWorker(): void {
  if (getEnv().NODE_ENV === "test" || notificationWorker) {
    return;
  }

  const connection = getRedisConnectionOptions();
  notificationQueue = new Queue<NotificationJobData>(QUEUE_NAME, { connection });
  notificationWorker = new Worker<NotificationJobData>(
    QUEUE_NAME,
    async (job) => {
      await processOutboxEvent(job.data.outboxId, { maxAttempts: 4 });
    },
    {
      connection,
      concurrency: 3,
    },
  );

  notificationWorker.on("failed", (job, err) => {
    logger.warn(
      { err, jobId: job?.id, outboxId: job?.data?.outboxId },
      "Notification delivery job failed",
    );
  });

  // Periodically recover any pending outbox events that were committed while Redis was unavailable
  void recoverPendingOutboxEvents();
  recoveryTimer = setInterval(() => {
    void recoverPendingOutboxEvents();
  }, 60_000);
  recoveryTimer.unref();
}

export async function enqueueNotificationOutbox(outboxId: string | null): Promise<void> {
  if (!outboxId || getEnv().NODE_ENV === "test" || getEnv().EMAIL_PROVIDER === "deferred") {
    return;
  }

  try {
    if (!notificationQueue) {
      notificationQueue = new Queue<NotificationJobData>(QUEUE_NAME, {
        connection: getRedisConnectionOptions(),
      });
    }

    await notificationQueue.add(
      "deliver-notification",
      { outboxId },
      {
        jobId: `outbox_${outboxId}`,
        attempts: 4,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    );
  } catch (err) {
    logger.warn(
      { err, outboxId },
      "Failed to enqueue notification outbox event; will be recovered from outbox",
    );
  }
}

export async function enqueueNotificationOutboxBatch(outboxIds: Array<string | null>): Promise<void> {
  for (const id of outboxIds) {
    if (id) {
      await enqueueNotificationOutbox(id);
    }
  }
}

export async function recoverPendingOutboxEvents(): Promise<number> {
  if (getEnv().EMAIL_PROVIDER === "deferred") {
    return 0;
  }
  try {
    const ids = await listPendingOutboxIds(50);
    for (const id of ids) {
      await enqueueNotificationOutbox(id);
    }
    return ids.length;
  } catch (err) {
    logger.warn({ err }, "Outbox recovery sweep failed");
    return 0;
  }
}

export async function closeNotificationQueue(): Promise<void> {
  if (recoveryTimer) {
    clearInterval(recoveryTimer);
    recoveryTimer = null;
  }
  if (notificationWorker) {
    await notificationWorker.close();
    notificationWorker = null;
  }
  if (notificationQueue) {
    await notificationQueue.close();
    notificationQueue = null;
  }
}
