import { Queue, Worker } from "bullmq";
import { getEnv } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { processReportMatching } from "./matching.service.js";

const QUEUE_NAME = "lostloop-matching";

interface MatchJobData {
  reportId: string;
  force?: boolean;
}

let matchQueue: Queue<MatchJobData> | null = null;
let matchWorker: Worker<MatchJobData> | null = null;

function getRedisConnectionOptions() {
  const url = new URL(getEnv().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    maxRetriesPerRequest: null,
  };
}

export function startMatchingWorker(): void {
  if (getEnv().NODE_ENV === "test" || matchWorker) {
    return;
  }

  const connection = getRedisConnectionOptions();
  matchQueue = new Queue<MatchJobData>(QUEUE_NAME, { connection });
  matchWorker = new Worker<MatchJobData>(
    QUEUE_NAME,
    async (job) => {
      await processReportMatching(job.data.reportId, { force: job.data.force });
    },
    {
      connection,
      concurrency: 2,
    },
  );

  matchWorker.on("failed", (job, err) => {
    logger.warn({ err, jobId: job?.id, reportId: job?.data?.reportId }, "Matching job failed");
  });
}

export async function enqueueReportMatching(
  reportId: string,
  options?: { force?: boolean },
): Promise<void> {
  if (getEnv().NODE_ENV === "test") {
    return;
  }

  try {
    if (!matchQueue) {
      matchQueue = new Queue<MatchJobData>(QUEUE_NAME, {
        connection: getRedisConnectionOptions(),
      });
    }

    const bucket = Math.floor(Date.now() / 5000);
    await matchQueue.add(
      "match-report",
      { reportId, force: options?.force },
      {
        jobId: `match_${reportId}_${options?.force ? "force" : bucket}`,
        attempts: 3,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  } catch (err) {
    logger.warn({ err, reportId }, "Failed to enqueue matching job; report saved without blocking");
  }
}

export async function closeMatchingQueue(): Promise<void> {
  if (matchWorker) {
    await matchWorker.close();
    matchWorker = null;
  }
  if (matchQueue) {
    await matchQueue.close();
    matchQueue = null;
  }
}
