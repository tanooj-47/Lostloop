import { Queue, Worker } from "bullmq";
import type { PoolClient } from "pg";
import type { DetectionWorkerStatus } from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { getPool } from "../../db/pool.js";
import {
  DETECTION_RULE_CODES,
  runDetectionRules,
  type DetectionConfig,
  type DetectionRuleCode,
} from "./detection.service.js";

const QUEUE_NAME = "lostloop-detection";
const STALE_LOCK_MINUTES = 5;
const DEFAULT_POLL_MS = 30_000;
const DEFAULT_RECONCILE_MS = 15 * 60_000;

export type DetectionEventType =
  | "REPORT_CREATED"
  | "REPORT_UPDATED"
  | "CLAIM_SUBMITTED"
  | "CLAIM_REJECTED"
  | "REPORT_FLAGGED"
  | "SCHEDULED_RECONCILIATION"
  | "MANUAL_SCAN";

interface DetectionJobData {
  jobId: string;
}

interface DetectionJobRow {
  id: string;
  event_type: DetectionEventType;
  rule_codes: DetectionRuleCode[];
  target_user_id: string | null;
  target_report_id: string | null;
  attempts: number;
  max_attempts: number;
}

let detectionQueue: Queue<DetectionJobData> | null = null;
let detectionWorker: Worker<DetectionJobData> | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let reconcileTimer: NodeJS.Timeout | null = null;

function getRedisConnectionOptions() {
  const url = new URL(getEnv().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    maxRetriesPerRequest: null,
  };
}

export async function recordDetectionJob(
  client: PoolClient,
  input: {
    eventType: DetectionEventType;
    ruleCodes: DetectionRuleCode[];
    targetUserId?: string | null;
    targetReportId?: string | null;
    dedupeKey?: string | null;
    maxAttempts?: number;
  },
): Promise<string | null> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO detection_jobs (
       event_type, rule_codes, target_user_id, target_report_id, dedupe_key, max_attempts
     )
     VALUES ($1, $2::text[], $3, $4, $5, $6)
     ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('PENDING', 'PROCESSING')
     DO NOTHING
     RETURNING id`,
    [
      input.eventType,
      input.ruleCodes,
      input.targetUserId ?? null,
      input.targetReportId ?? null,
      input.dedupeKey ?? null,
      input.maxAttempts ?? 4,
    ],
  );
  return res.rows[0]?.id ?? null;
}

export async function enqueueDetectionJob(jobId: string | null): Promise<void> {
  if (!jobId || getEnv().NODE_ENV === "test") {
    return;
  }
  try {
    if (!detectionQueue) {
      detectionQueue = new Queue<DetectionJobData>(QUEUE_NAME, {
        connection: getRedisConnectionOptions(),
      });
    }
    await detectionQueue.add(
      "run-detection",
      { jobId },
      {
        jobId: `det_${jobId}`,
        removeOnComplete: 200,
        removeOnFail: 200,
      },
    );
  } catch (err) {
    logger.warn(
      { err, detectionJobId: jobId },
      "Failed to notify BullMQ detection queue; PostgreSQL polling will recover job",
    );
  }
}

async function claimJob(
  workerId: string,
  specificJobId?: string,
): Promise<DetectionJobRow | null> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const params: unknown[] = [STALE_LOCK_MINUTES];
    const idFilter = specificJobId ? (params.push(specificJobId), `AND id = $${params.length}`) : "";
    const res = await client.query<DetectionJobRow>(
      `SELECT id, event_type, rule_codes, target_user_id, target_report_id, attempts, max_attempts
       FROM detection_jobs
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

    const updated = await client.query<DetectionJobRow>(
      `UPDATE detection_jobs
       SET status = 'PROCESSING',
           attempts = attempts + 1,
           locked_at = NOW(),
           locked_by = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, event_type, rule_codes, target_user_id, target_report_id, attempts, max_attempts`,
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

async function executeClaimedJob(
  job: DetectionJobRow,
  options?: {
    configOverrides?: Partial<DetectionConfig>;
    runner?: typeof runDetectionRules;
  },
): Promise<{ alertsCreated: number; processingMs: number }> {
  const pool = getPool();
  const started = Date.now();
  try {
    const runner = options?.runner ?? runDetectionRules;
    const result = await runner({
      ruleCodes: job.rule_codes.length > 0 ? job.rule_codes : [...DETECTION_RULE_CODES],
      targetUserId: job.target_user_id,
      targetReportId: job.target_report_id,
      configOverrides: options?.configOverrides,
    });
    const processingMs = Math.max(1, Date.now() - started);

    await pool.query(
      `UPDATE detection_jobs
       SET status = 'COMPLETED',
           locked_at = NULL,
           locked_by = NULL,
           last_error = NULL,
           processing_ms = $2,
           alerts_created = $3,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [job.id, processingMs, result.alertsCreated],
    );

    logger.info(
      {
        detectionJobId: job.id,
        eventType: job.event_type,
        alertsCreated: result.alertsCreated,
        processingMs,
      },
      "Detection job completed",
    );
    return { alertsCreated: result.alertsCreated, processingMs };
  } catch (err) {
    const processingMs = Math.max(1, Date.now() - started);
    const errMsg = err instanceof Error ? err.message : String(err);
    const willRetry = job.attempts < job.max_attempts;
    const backoffSeconds = Math.min(300, Math.pow(2, job.attempts) * 5);

    const nextStatus = willRetry ? "PENDING" : "FAILED";
    await pool.query(
      `UPDATE detection_jobs
       SET status = $2::varchar,
           next_run_at = CASE WHEN $2::text = 'PENDING' THEN NOW() + ($3::int * INTERVAL '1 second') ELSE next_run_at END,
           locked_at = NULL,
           locked_by = NULL,
           last_error = $4,
           processing_ms = $5,
           updated_at = NOW()
       WHERE id = $1`,
      [job.id, nextStatus, backoffSeconds, errMsg.slice(0, 1000), processingMs],
    );

    logger.warn(
      {
        detectionJobId: job.id,
        eventType: job.event_type,
        attempts: job.attempts,
        maxAttempts: job.max_attempts,
        willRetry,
        err: errMsg,
      },
      "Detection job failed",
    );
    throw err;
  }
}

export async function processNextDetectionJob(
  workerId = `worker-${process.pid}`,
  options?: {
    configOverrides?: Partial<DetectionConfig>;
    runner?: typeof runDetectionRules;
  },
): Promise<boolean> {
  const job = await claimJob(workerId);
  if (!job) return false;
  try {
    await executeClaimedJob(job, options);
  } catch {
    // Failure persisted to detection_jobs
  }
  return true;
}

export async function processDetectionJobById(
  jobId: string,
  workerId = `worker-${process.pid}`,
  options?: {
    configOverrides?: Partial<DetectionConfig>;
    runner?: typeof runDetectionRules;
  },
): Promise<boolean> {
  const job = await claimJob(workerId, jobId);
  if (!job) return false;
  await executeClaimedJob(job, options);
  return true;
}

export async function drainPendingDetectionJobs(
  workerId = `worker-${process.pid}`,
  maxJobs = 50,
  options?: {
    configOverrides?: Partial<DetectionConfig>;
    runner?: typeof runDetectionRules;
  },
): Promise<number> {
  let processed = 0;
  while (processed < maxJobs) {
    const didWork = await processNextDetectionJob(workerId, options);
    if (!didWork) break;
    processed += 1;
  }
  return processed;
}

export async function scheduleRecurringReconciliation(
  bucketKey?: string,
): Promise<string | null> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hourBucket = bucketKey ?? new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH UTC
    const jobId = await recordDetectionJob(client, {
      eventType: "SCHEDULED_RECONCILIATION",
      ruleCodes: [...DETECTION_RULE_CODES],
      dedupeKey: `reconcile:${hourBucket}`,
    });
    await client.query("COMMIT");
    if (jobId) {
      await enqueueDetectionJob(jobId);
    }
    return jobId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getDetectionWorkerStatus(): Promise<DetectionWorkerStatus> {
  const pool = getPool();
  const res = await pool.query<{
    pending_jobs: string;
    processing_jobs: string;
    completed_jobs: string;
    failed_jobs: string;
    total_retries: string;
    last_success_at: Date | null;
    last_failure_at: Date | null;
    last_scheduled_run_at: Date | null;
    avg_processing_ms: string | null;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'PENDING')::text AS pending_jobs,
       COUNT(*) FILTER (WHERE status = 'PROCESSING')::text AS processing_jobs,
       COUNT(*) FILTER (WHERE status = 'COMPLETED')::text AS completed_jobs,
       COUNT(*) FILTER (WHERE status = 'FAILED')::text AS failed_jobs,
       COALESCE(SUM(GREATEST(attempts - 1, 0)), 0)::text AS total_retries,
       MAX(completed_at) FILTER (WHERE status = 'COMPLETED') AS last_success_at,
       MAX(updated_at) FILTER (WHERE status = 'FAILED') AS last_failure_at,
       MAX(completed_at) FILTER (WHERE event_type = 'SCHEDULED_RECONCILIATION' AND status = 'COMPLETED') AS last_scheduled_run_at,
       ROUND(AVG(processing_ms) FILTER (WHERE status = 'COMPLETED'))::text AS avg_processing_ms
     FROM detection_jobs`,
  );
  const r = res.rows[0]!;
  return {
    workerRunning: Boolean(detectionWorker || pollTimer),
    pendingJobs: Number(r.pending_jobs),
    processingJobs: Number(r.processing_jobs),
    completedJobs: Number(r.completed_jobs),
    failedJobs: Number(r.failed_jobs),
    totalRetries: Number(r.total_retries),
    lastSuccessAt: r.last_success_at ? r.last_success_at.toISOString() : null,
    lastFailureAt: r.last_failure_at ? r.last_failure_at.toISOString() : null,
    lastScheduledRunAt: r.last_scheduled_run_at ? r.last_scheduled_run_at.toISOString() : null,
    avgProcessingMs: r.avg_processing_ms !== null ? Number(r.avg_processing_ms) : null,
  };
}

export function startDetectionWorker(): void {
  if (getEnv().NODE_ENV === "test" || detectionWorker) {
    return;
  }

  const connection = getRedisConnectionOptions();
  detectionQueue = new Queue<DetectionJobData>(QUEUE_NAME, { connection });
  detectionWorker = new Worker<DetectionJobData>(
    QUEUE_NAME,
    async (job) => {
      await processDetectionJobById(job.data.jobId, `bullmq-${process.pid}`);
    },
    { connection, concurrency: 2 },
  );

  detectionWorker.on("failed", (job, err) => {
    logger.warn(
      { err, bullmqJobId: job?.id, detectionJobId: job?.data?.jobId },
      "Detection BullMQ job failed",
    );
  });

  // Periodic polling & stale-lock recovery (survives Redis unavailability or worker restarts)
  void drainPendingDetectionJobs(`poll-${process.pid}`);
  pollTimer = setInterval(() => {
    void drainPendingDetectionJobs(`poll-${process.pid}`);
  }, DEFAULT_POLL_MS);
  pollTimer.unref();

  // Recurring reconciliation scheduler
  reconcileTimer = setInterval(() => {
    void scheduleRecurringReconciliation().catch((err) => {
      logger.warn({ err }, "Scheduled detection reconciliation failed to enqueue");
    });
  }, DEFAULT_RECONCILE_MS);
  reconcileTimer.unref();
}

export async function closeDetectionWorker(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (reconcileTimer) {
    clearInterval(reconcileTimer);
    reconcileTimer = null;
  }
  if (detectionWorker) {
    await detectionWorker.close();
    detectionWorker = null;
  }
  if (detectionQueue) {
    await detectionQueue.close();
    detectionQueue = null;
  }
}
