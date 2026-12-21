import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setAiClient, type AiClient } from "./services/ai-client.js";
import { runControlledBackfill } from "./services/matching/backfill.js";
import {
  processReportMatching,
  retrieveMultimodalCandidates,
} from "./services/matching/matching.service.js";
import {
  drainPendingMatchingJobs,
  processNextMatchingJob,
  recordMatchingJob,
} from "./services/matching/queue.js";
import {
  activateEmbeddingModelVersion,
  stageAndActivateEmbedding,
  stageReadyEmbedding,
} from "./services/matching/retrieval.js";
import { WorkersAiError } from "./services/workers-ai-client.js";

process.env.NODE_ENV = "test";
getEnv();

function makeUnitVec(dims: number, hotIdx: number): number[] {
  const v = new Array<number>(dims).fill(0);
  v[hotIdx] = 1;
  return v;
}

function toLit(v: number[]): string {
  return `[${v.join(",")}]`;
}

describe("Gate 2 Controlled AI Migration & Durable Outbox", () => {
  let dbAvailable = false;
  let userId = "";
  let lostId = "";
  let foundId = "";

  beforeAll(async () => {
    try {
      await getPool().query("SELECT 1");
      dbAvailable = true;
    } catch {
      dbAvailable = false;
      return;
    }

    await runMigrations();

    const email = `gate2-test-${Date.now()}@lostloop.local`;
    const uRes = await getPool().query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, email_verified_at)
       VALUES ($1, 'hash', 'Gate 2 QA', 'USER', NOW())
       RETURNING id`,
      [email],
    );
    userId = uRes.rows[0]!.id;

    const r1 = await getPool().query<{ id: string }>(
      `INSERT INTO item_reports (user_id, report_type, title, description, category, location_description, incident_date, status)
       VALUES ($1, 'LOST', 'Lost Fossil Wallet', 'Black leather wallet', 'WALLET_BAG', 'Library', '2026-12-20', 'OPEN')
       RETURNING id`,
      [userId],
    );
    lostId = r1.rows[0]!.id;

    const r2 = await getPool().query<{ id: string }>(
      `INSERT INTO item_reports (user_id, report_type, title, description, category, location_description, incident_date, status)
       VALUES ($1, 'FOUND', 'Found Fossil Wallet', 'Black leather wallet', 'WALLET_BAG', 'Library', '2026-12-20', 'OPEN')
       RETURNING id`,
      [userId],
    );
    foundId = r2.rows[0]!.id;
  });

  afterAll(async () => {
    setAiClient(null);
    if (dbAvailable && userId) {
      await getPool().query("DELETE FROM users WHERE id = $1", [userId]);
    }
    await closePool();
    await closeRedis();
  });

  it("verifies 0015 partial HNSW indexes, version isolation, staging, activation, and rollback", async () => {
    if (!dbAvailable) return;

    // 1. Check 0015 HNSW indexes exist
    const idxRes = await getPool().query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM pg_indexes
       WHERE tablename = 'report_embedding_versions'
         AND indexname LIKE 'idx_rev_%_gemma2_hnsw_%'`,
    );
    expect(Number(idxRes.rows[0]!.count)).toBe(32);

    // 2. Stage & activate MiniLM (384d) as baseline
    const minilmVec = makeUnitVec(384, 0);
    await stageAndActivateEmbedding({
      reportId: lostId,
      modality: "TEXT",
      provider: "sentence_transformers",
      model: "sentence-transformers/all-MiniLM-L6-v2",
      modelVersion: "all-MiniLM-L6-v2@v1",
      dimensions: 384,
      contentHash: "h-lost",
      vector: minilmVec,
      vectorLiteral: toLit(minilmVec),
    });
    await stageAndActivateEmbedding({
      reportId: foundId,
      modality: "TEXT",
      provider: "sentence_transformers",
      model: "sentence-transformers/all-MiniLM-L6-v2",
      modelVersion: "all-MiniLM-L6-v2@v1",
      dimensions: 384,
      contentHash: "h-found",
      vector: minilmVec,
      vectorLiteral: toLit(minilmVec),
    });

    // 3. Shadow-stage EmbeddingGemma 2 (512d) WITHOUT deactivating MiniLM
    const gemmaVec = makeUnitVec(512, 7);
    await stageReadyEmbedding({
      reportId: lostId,
      modality: "TEXT",
      provider: "cloudflare_workers_ai",
      model: "@cf/google/embeddinggemma-2",
      modelVersion: "embeddinggemma-2@v1-512d",
      dimensions: 512,
      contentHash: "h-lost",
      vector: gemmaVec,
      vectorLiteral: toLit(gemmaVec),
    });
    await stageReadyEmbedding({
      reportId: foundId,
      modality: "TEXT",
      provider: "cloudflare_workers_ai",
      model: "@cf/google/embeddinggemma-2",
      modelVersion: "embeddinggemma-2@v1-512d",
      dimensions: 512,
      contentHash: "h-found",
      vector: gemmaVec,
      vectorLiteral: toLit(gemmaVec),
    });

    // MiniLM must still be active
    const activeBefore = await getPool().query<{ model: string }>(
      `SELECT model FROM report_embedding_versions WHERE report_id = $1 AND modality = 'TEXT' AND is_active = TRUE`,
      [lostId],
    );
    expect(activeBefore.rows[0]!.model).toBe("sentence-transformers/all-MiniLM-L6-v2");

    // Version isolation: querying EmbeddingGemma must not match MiniLM if not activated
    const isolated = await retrieveMultimodalCandidates({
      reportId: lostId,
      reportType: "LOST",
      category: "WALLET_BAG",
      textVectorText: toLit(gemmaVec),
      textDimensions: 512,
      textModel: "@cf/google/embeddinggemma-2",
      textModelVersion: "embeddinggemma-2@v1-512d",
      imageVectorText: null,
      imageDimensions: null,
      imageModel: null,
      imageModelVersion: null,
    });
    expect(isolated.textCandidates).toHaveLength(0);

    // 4. Controlled activation of EmbeddingGemma 2
    const act = await activateEmbeddingModelVersion({
      modality: "TEXT",
      model: "@cf/google/embeddinggemma-2",
      modelVersion: "embeddinggemma-2@v1-512d",
    });
    expect(act.activated).toBeGreaterThanOrEqual(2);

    const gemmaHit = await retrieveMultimodalCandidates({
      reportId: lostId,
      reportType: "LOST",
      category: "WALLET_BAG",
      textVectorText: toLit(gemmaVec),
      textDimensions: 512,
      textModel: "@cf/google/embeddinggemma-2",
      textModelVersion: "embeddinggemma-2@v1-512d",
      imageVectorText: null,
      imageDimensions: null,
      imageModel: null,
      imageModelVersion: null,
    });
    expect(gemmaHit.textCandidates.some((c) => c.id === foundId)).toBe(true);

    // 5. Instant rollback to MiniLM (old embeddings preserved)
    await activateEmbeddingModelVersion({
      modality: "TEXT",
      model: "sentence-transformers/all-MiniLM-L6-v2",
      modelVersion: "all-MiniLM-L6-v2@v1",
    });
    const activeAfterRollback = await getPool().query<{ model: string }>(
      `SELECT model FROM report_embedding_versions WHERE report_id = $1 AND modality = 'TEXT' AND is_active = TRUE`,
      [lostId],
    );
    expect(activeAfterRollback.rows[0]!.model).toBe("sentence-transformers/all-MiniLM-L6-v2");
  });

  it("persists matching_jobs durably, deduplicates, retries transient failures, and dead-letters", async () => {
    if (!dbAvailable) return;

    const dedupe = `gate2-dedupe-${Date.now()}`;
    const j1 = await recordMatchingJob({ reportId: lostId, dedupeKey: dedupe, maxAttempts: 2 });
    const j2 = await recordMatchingJob({ reportId: lostId, dedupeKey: dedupe, maxAttempts: 2 });
    expect(j1).toBeTruthy();
    expect(j2).toBeNull();

    // Force a transient failure then permanent dead-letter
    const failingAi: AiClient = {
      embedText: async () => {
        throw new WorkersAiError("Simulated 503", { code: "TRANSIENT_ERROR", statusCode: 503, retryable: true });
      },
      embedImage: async () => {
        throw new WorkersAiError("Simulated 503", { code: "TRANSIENT_ERROR", statusCode: 503, retryable: true });
      },
    };
    setAiClient(failingAi);

    await processNextMatchingJob("test-worker-1");
    const after1 = await getPool().query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM matching_jobs WHERE id = $1",
      [j1],
    );
    expect(after1.rows[0]!.status).toBe("PENDING");
    expect(after1.rows[0]!.attempts).toBe(1);

    // Move next_run_at to NOW() and exhaust attempts -> FAILED dead-letter
    await getPool().query("UPDATE matching_jobs SET next_run_at = NOW() WHERE id = $1", [j1]);
    await processNextMatchingJob("test-worker-2");
    const after2 = await getPool().query<{ status: string; attempts: number; last_error: string }>(
      "SELECT status, attempts, last_error FROM matching_jobs WHERE id = $1",
      [j1],
    );
    expect(after2.rows[0]!.status).toBe("FAILED");
    expect(after2.rows[0]!.attempts).toBe(2);
    expect(after2.rows[0]!.last_error).toContain("503");

    // Clean working client drains a fresh job cleanly
    const okVec = makeUnitVec(512, 3);
    setAiClient({
      embedText: async () => ({
        provider: "cloudflare_workers_ai",
        model: "@cf/google/embeddinggemma-2",
        modelVersion: "embeddinggemma-2@v1-512d",
        dimensions: 512,
        vector: okVec,
      }),
      embedImage: async () => ({
        provider: "cloudflare_workers_ai",
        model: "@cf/google/embeddinggemma-2",
        modelVersion: "embeddinggemma-2@v1-512d",
        dimensions: 512,
        vector: okVec,
      }),
    });

    const j3 = await recordMatchingJob({ reportId: lostId, force: true, dedupeKey: `gate2-ok-${Date.now()}` });
    const drained = await drainPendingMatchingJobs("test-worker-ok", 5);
    expect(drained).toBeGreaterThanOrEqual(1);
    const after3 = await getPool().query<{ status: string }>(
      "SELECT status FROM matching_jobs WHERE id = $1",
      [j3],
    );
    expect(after3.rows[0]!.status).toBe("COMPLETED");
  });

  it("supports resumable shadow backfill without overwriting active embeddings", async () => {
    if (!dbAvailable) return;

    const tagModel = "@cf/google/embeddinggemma-2-shadow-test";
    const tagVer = "embeddinggemma-2@shadow-v1";
    const v512 = makeUnitVec(512, 9);
    setAiClient({
      embedText: async () => ({
        provider: "cloudflare_workers_ai",
        model: tagModel,
        modelVersion: tagVer,
        dimensions: 512,
        vector: v512,
      }),
      embedImage: async () => ({
        provider: "cloudflare_workers_ai",
        model: tagModel,
        modelVersion: tagVer,
        dimensions: 512,
        vector: v512,
      }),
    });

    let cursor: string | null = null;
    let totalStaged = 0;
    let hasMore = true;
    let batches = 0;
    while (hasMore && batches < 50) {
      const batch = await runControlledBackfill({
        targetModel: tagModel,
        targetModelVersion: tagVer,
        modality: "TEXT",
        batchSize: 10,
        activate: false,
        cursorCreatedAt: cursor,
      });
      totalStaged += batch.staged;
      expect(batch.failed).toBe(0);
      cursor = batch.nextCursor;
      hasMore = batch.hasMore;
      batches += 1;
    }
    expect(hasMore).toBe(false);
    expect(totalStaged).toBeGreaterThanOrEqual(2);

    // Resumable: second run skips all already-staged reports
    const second = await runControlledBackfill({
      targetModel: tagModel,
      targetModelVersion: tagVer,
      modality: "TEXT",
      batchSize: 10,
      activate: false,
    });
    expect(second.scanned).toBe(0);

    // Clean up test shadow rows
    await getPool().query("DELETE FROM report_embedding_versions WHERE model = $1", [tagModel]);
    await processReportMatching(lostId, { force: false, skipNotifications: true });
  });
});
