import { Queue, Worker } from "bullmq";
import { getEnv } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { getPool } from "../../db/pool.js";
import { WorkersAiError } from "../workers-ai-client.js";
import { processReportMatching } from "./matching.service.js";

const QUEUE_NAME = "lostloop-matching";
const STALE_LOCK_MINUTES = 5;
const DEFAULT_POLL_MS = 30_000;

interface MatchJobData {
  jobId?: string;
  reportId: string;
  force?: boolean;
}

export interface MatchingJobRow {
  id: string;
  report_id: string;
  modality: "TEXT" | "IMAGE" | "BOTH";
  force: boolean;
  attempts: number;
  max_attempts: number;
}

let matchQueue: Queue<MatchJobData> | null = null;
let matchWorker: Worker<MatchJobData> | null = null;
let pollTimer: NodeJS.Timeout | null = null;

function getRedisConnectionOptions() {
  const url = new URL(getEnv().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    maxRetriesPerRequest: null,
  };
}

export async function recordMatchingJob(input: {
  reportId: string;
  modality?: "TEXT" | "IMAGE" | "BOTH";
  force?: boolean;
  dedupeKey?: string;
  maxAttempts?: number;
}): Promise<string | null> {
  const bucket = Math.floor(Date.now() / 5000);
  const modality = input.modality ?? "BOTH";
  const force = Boolean(input.force);
  const dedupeKey =
    input.dedupeKey ?? `match:${input.reportId}:${modality}:${force ? "force" : bucket}`;

  const res = await getPool().query<{ id: string }>(
    `INSERT INTO matching_jobs (report_id, modality, force, dedupe_key, max_attempts)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'PROCESSING')
     DO NOTHING
     RETURNING id`,
    [input.reportId, modality, force, dedupeKey, input.maxAttempts ?? 5],
  );
  return res.rows[0]?.id ?? null;
}

async function claimMatchingJob(
  workerId: string,
  specificJobId?: string,
): Promise<MatchingJobRow | null> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const params: unknown[] = [STALE_LOCK_MINUTES];
    const idFilter = specificJobId ? (params.push(specificJobId), `AND id = $${params.length}`) : "";
    const res = await client.query<MatchingJobRow>(
      `SELECT id, report_id, modality, force, attempts, max_attempts
       FROM matching_jobs
       WHERE (
         (status = 'PENDING' AND next_run_at <= NOW())
         OR (status = 'PROCESSING' AND locked_at < NOW() - ($1::int * INTERVAL '1 minute'))
       )
       ${idFilter}
       ORDER BY next_run_at ASC, created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1`,
      params,
    );
    const job = res.rows[0];
    if (!job) {
      await client.query("COMMIT");
      return null;
    }

    const updated = await client.query<MatchingJobRow>(
      `UPDATE matching_jobs
       SET status = 'PROCESSING',
           attempts = attempts + 1,
           locked_at = NOW(),
           locked_by = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, report_id, modality, force, attempts, max_attempts`,
      [job.id, workerId],
    );
    await client.query("COMMIT");
    return updated.rows[0] ?? null;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function executeClaimedMatchingJob(job: MatchingJobRow): Promise<void> {
  const startedAt = Date.now();
  try {
    const result = await processReportMatching(job.report_id, {
      force: job.force,
      modality: job.modality,
    });
    const processingMs = Date.now() - startedAt;
    await getPool().query(
      `UPDATE matching_jobs
       SET status = 'COMPLETED',
           processing_ms = $2,
           matches_upserted = $3,
           completed_at = NOW(),
           locked_at = NULL,
           locked_by = NULL,
           last_error = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [job.id, processingMs, result.matchesUpserted],
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Matching job failed";
    const nonRetryable = err instanceof WorkersAiError && !err.retryable;
    const exhausted = nonRetryable || job.attempts >= job.max_attempts;
    const backoffMs =
      err instanceof WorkersAiError && err.code === "RATE_LIMITED"
        ? (err.retryAfterMs ?? 60_000)
        : Math.min(300_000, 2_000 * 2 ** Math.max(0, job.attempts - 1));

    await getPool().query(
      `UPDATE matching_jobs
       SET status = $2::text,
           next_run_at = CASE WHEN $2::text = 'PENDING' THEN NOW() + ($3::int * INTERVAL '1 millisecond') ELSE next_run_at END,
           locked_at = NULL,
           locked_by = NULL,
           last_error = $4,
           updated_at = NOW()
       WHERE id = $1`,
      [job.id, exhausted ? "FAILED" : "PENDING", backoffMs, message.slice(0, 1000)],
    );
    logger.warn(
      { err, matchingJobId: job.id, reportId: job.report_id, attempts: job.attempts, exhausted },
      "Matching job execution failed",
    );
    if (exhausted) {
      throw err;
    }
  }
}

export async function processNextMatchingJob(workerId = `worker-${process.pid}`): Promise<boolean> {
  const job = await claimMatchingJob(workerId);
  if (!job) return false;
  try {
    await executeClaimedMatchingJob(job);
  } catch {
    // Failure persisted to matching_jobs
  }
  return true;
}

export async function processMatchingJobById(
  jobId: string,
  workerId = `worker-${process.pid}`,
): Promise<boolean> {
  const job = await claimMatchingJob(workerId, jobId);
  if (!job) return false;
  await executeClaimedMatchingJob(job);
  return true;
}

export async function drainPendingMatchingJobs(
  workerId = `worker-${process.pid}`,
  maxJobs = 50,
): Promise<number> {
  let processed = 0;
  while (processed < maxJobs) {
    const didWork = await processNextMatchingJob(workerId);
    if (!didWork) break;
    processed += 1;
  }
  return processed;
}

export function startMatchingWorker(): void {
  const env = getEnv();
  if (env.NODE_ENV === "test" || pollTimer) {
    return;
  }

  if (env.QUEUE_DRIVER === "bullmq") {
    const connection = getRedisConnectionOptions();
    matchQueue = new Queue<MatchJobData>(QUEUE_NAME, { connection });
    matchWorker = new Worker<MatchJobData>(
      QUEUE_NAME,
      async (job) => {
        if (job.data.jobId) {
          await processMatchingJobById(job.data.jobId, `bullmq-${process.pid}`);
        } else {
          await processReportMatching(job.data.reportId, { force: job.data.force });
        }
      },
      { connection, concurrency: 2 },
    );

    matchWorker.on("failed", (job, err) => {
      logger.warn({ err, jobId: job?.id, reportId: job?.data?.reportId }, "Matching BullMQ job failed");
    });
  }

  void drainPendingMatchingJobs(`poll-${process.pid}`);
  pollTimer = setInterval(() => {
    void drainPendingMatchingJobs(`poll-${process.pid}`);
  }, DEFAULT_POLL_MS);
  pollTimer.unref();
}

export async function enqueueReportMatching(
  reportId: string,
  options?: { force?: boolean; modality?: "TEXT" | "IMAGE" | "BOTH" },
): Promise<void> {
  const env = getEnv();
  if (env.NODE_ENV === "test") {
    return;
  }

  let jobId: string | null = null;
  try {
    jobId = await recordMatchingJob({
      reportId,
      modality: options?.modality,
      force: options?.force,
    });
  } catch (err) {
    logger.warn({ err, reportId }, "Failed to persist matching job to PostgreSQL outbox");
    return;
  }

  if (!jobId || env.QUEUE_DRIVER !== "bullmq") {
    return;
  }

  try {
    if (!matchQueue) {
      matchQueue = new Queue<MatchJobData>(QUEUE_NAME, {
        connection: getRedisConnectionOptions(),
      });
    }

    await matchQueue.add(
      "match-report",
      { jobId, reportId, force: options?.force },
      {
        jobId: `match_${jobId}`,
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  } catch (err) {
    logger.warn(
      { err, reportId, matchingJobId: jobId },
      "Failed to enqueue BullMQ matching notification; PostgreSQL outbox will recover",
    );
  }
}

export async function closeMatchingQueue(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (matchWorker) {
    await matchWorker.close();
    matchWorker = null;
  }
  if (matchQueue) {
    await matchQueue.close();
    matchQueue = null;
  }
}
