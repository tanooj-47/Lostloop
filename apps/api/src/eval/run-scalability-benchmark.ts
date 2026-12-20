import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { getEnv } from "../config/env.js";
import { closeRedis } from "../config/redis.js";
import { runMigrations } from "../db/migrate.js";
import { closePool, getPool } from "../db/pool.js";

const SEED = 20261220;
const SCALES = [520, 10_000, 50_000] as const;
const NUM_QUERIES = 20;
const TOP_K = 50;
const CATEGORIES = [
  "WALLET_BAG",
  "ELECTRONICS",
  "KEYS",
  "CLOTHING",
  "DOCUMENTS",
  "ACCESSORIES",
  "BOOKS",
  "OTHER",
] as const;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomUnitVector(rng: () => number, dims: number): number[] {
  const vec = new Array<number>(dims);
  let sumSq = 0;
  for (let i = 0; i < dims; i++) {
    // Box-Muller-like cheap zero-mean Gaussian approximation (sum of 3 uniforms - 1.5)
    const v = rng() + rng() + rng() - 1.5;
    vec[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq) || 1;
  for (let i = 0; i < dims; i++) {
    vec[i] = Number((vec[i]! / norm).toFixed(5));
  }
  return vec;
}

function perturbUnitVector(rng: () => number, base: number[], noiseScale: number): number[] {
  const dims = base.length;
  const vec = new Array<number>(dims);
  let sumSq = 0;
  for (let i = 0; i < dims; i++) {
    const v = base[i]! + (rng() - 0.5) * noiseScale;
    vec[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq) || 1;
  for (let i = 0; i < dims; i++) {
    vec[i] = Number((vec[i]! / norm).toFixed(5));
  }
  return vec;
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx]!.toFixed(2));
}

function summarizePlanNode(planLines: string[]): string {
  const scanLines = planLines.filter((l) =>
    /Index Scan|Bitmap Index Scan|Seq Scan|Parallel Seq Scan/i.test(l),
  );
  return scanLines.map((l) => l.trim()).slice(0, 3).join(" | ");
}

async function insertBatch(
  pool: ReturnType<typeof getPool>,
  userId: string,
  startIdx: number,
  count: number,
  rng: () => number,
  plantedQueriesText: number[][],
  plantedQueriesImage: number[][],
) {
  const CHUNK = 500;
  for (let offset = 0; offset < count; offset += CHUNK) {
    const batchSize = Math.min(CHUNK, count - offset);
    const titles: string[] = [];
    const categories: string[] = [];
    const textHashes: string[] = [];
    const textVecs: string[] = [];
    const imgHashes: string[] = [];
    const imgVecs: string[] = [];

    for (let i = 0; i < batchSize; i++) {
      const idx = startIdx + offset + i;
      const cat = CATEGORIES[idx % CATEGORIES.length]!;
      titles.push(`Scale benchmark item #${idx}`);
      categories.push(cat);
      textHashes.push(`scale-text-${idx}`);
      imgHashes.push(`scale-img-${idx}`);

      // Plant 1 close neighbor per query in the first 20 rows so exact & HNSW have clear targets
      const tVec =
        idx < NUM_QUERIES
          ? perturbUnitVector(rng, plantedQueriesText[idx]!, 0.08)
          : randomUnitVector(rng, 384);
      const iVec =
        idx < NUM_QUERIES
          ? perturbUnitVector(rng, plantedQueriesImage[idx]!, 0.08)
          : randomUnitVector(rng, 512);

      textVecs.push(toVectorLiteral(tVec));
      imgVecs.push(toVectorLiteral(iVec));
    }

    const repRes = await pool.query<{ id: string }>(
      `INSERT INTO item_reports (
         user_id, report_type, title, description, category,
         location_description, incident_date, status
       )
       SELECT $1, 'FOUND', u.title, 'Synthetic scalability benchmark item', u.category,
              'Benchmark Zone', '2026-12-18', 'OPEN'
       FROM UNNEST($2::text[], $3::text[]) AS u(title, category)
       RETURNING id`,
      [userId, titles, categories],
    );
    const ids = repRes.rows.map((r) => r.id);

    await pool.query(
      `INSERT INTO report_embedding_versions (
         report_id, modality, provider, model, model_version, dimensions,
         content_hash, vector_data, status, is_active
       )
       SELECT u.id, 'TEXT', 'sentence_transformers', 'sentence-transformers/all-MiniLM-L6-v2',
              'all-MiniLM-L6-v2@v1', 384, u.h, u.v::vector, 'READY', TRUE
       FROM UNNEST($1::uuid[], $2::text[], $3::text[]) AS u(id, h, v)`,
      [ids, textHashes, textVecs],
    );

    await pool.query(
      `INSERT INTO report_embedding_versions (
         report_id, modality, provider, model, model_version, dimensions,
         content_hash, vector_data, status, is_active
       )
       SELECT u.id, 'IMAGE', 'clip_transformers', 'openai/clip-vit-base-patch32',
              'clip-vit-base-patch32@v1', 512, u.h, u.v::vector, 'READY', TRUE
       FROM UNNEST($1::uuid[], $2::text[], $3::text[]) AS u(id, h, v)`,
      [ids, imgHashes, imgVecs],
    );
  }
}

async function measureModalityAtScale(
  pool: ReturnType<typeof getPool>,
  scale: number,
  modality: "TEXT" | "IMAGE",
  queries: string[],
) {
  const isText = modality === "TEXT";
  const dims = isText ? 384 : 512;
  const model = isText
    ? "sentence-transformers/all-MiniLM-L6-v2"
    : "openai/clip-vit-base-patch32";
  const modelVersion = isText ? "all-MiniLM-L6-v2@v1" : "clip-vit-base-patch32@v1";

  const sql = `
    SELECT r.id
    FROM item_reports r
    INNER JOIN report_embedding_versions v
      ON v.report_id = r.id
     AND v.modality = '${modality}'
     AND v.is_active = TRUE
     AND v.status = 'READY'
    WHERE r.deleted_at IS NULL
      AND r.status = 'OPEN'
      AND r.report_type = 'FOUND'
      AND v.model = '${model}'
      AND v.dimensions = ${dims}
      AND v.model_version = '${modelVersion}'
      AND (r.category = $2 OR r.category = 'OTHER' OR $2 = 'OTHER')
    ORDER BY (v.vector_data::vector(${dims})) <=> $1::vector(${dims}) ASC
    LIMIT ${TOP_K}
  `;

  const latencies: number[] = [];
  const recalls: number[] = [];
  let samplePlan: string[] = [];

  for (let qi = 0; qi < queries.length; qi++) {
    const vecLit = queries[qi]!;
    const cat = CATEGORIES[qi % CATEGORIES.length]!;

    // Normal planner execution
    const t0 = performance.now();
    const normalRes = await pool.query<{ id: string }>(sql, [vecLit, cat]);
    latencies.push(performance.now() - t0);
    const normalIds = new Set(normalRes.rows.map((r) => r.id));

    // Exact baseline (disable index & bitmap scans inside local TX to compute ground-truth top-50)
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL enable_indexscan = off");
      await client.query("SET LOCAL enable_bitmapscan = off");
      const exactRes = await client.query<{ id: string }>(sql, [vecLit, cat]);
      await client.query("ROLLBACK");

      const exactIds = exactRes.rows.map((r) => r.id);
      const hits = exactIds.filter((id) => normalIds.has(id)).length;
      recalls.push(exactIds.length > 0 ? hits / exactIds.length : 1);
    } finally {
      client.release();
    }

    if (qi === 0) {
      const expRes = await pool.query<{ "QUERY PLAN": string }>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`,
        [vecLit, cat],
      );
      samplePlan = expRes.rows.map((r) => r["QUERY PLAN"]);
    }
  }

  return {
    candidateCount: scale,
    modality,
    plannerSummary: summarizePlanNode(samplePlan),
    meanLatencyMs: mean(latencies),
    p95LatencyMs: percentile(latencies, 95),
    recallAt50VsExact: Number(
      (recalls.reduce((a, b) => a + b, 0) / recalls.length).toFixed(4),
    ),
    explainAnalyze: samplePlan,
  };
}

async function main() {
  getEnv();
  await runMigrations();
  const pool = getPool();
  const benchEmail = "pgvector-scale-bench@lostloop.local";
  const rng = mulberry32(SEED);

  const plantedQueriesText = Array.from({ length: NUM_QUERIES }, () =>
    randomUnitVector(rng, 384),
  );
  const plantedQueriesImage = Array.from({ length: NUM_QUERIES }, () =>
    randomUnitVector(rng, 512),
  );
  const textQueryLiterals = plantedQueriesText.map(toVectorLiteral);
  const imageQueryLiterals = plantedQueriesImage.map(toVectorLiteral);

  await pool.query("DELETE FROM users WHERE email = $1", [benchEmail]);

  try {
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, email_verified_at, is_active)
       VALUES ($1, 'bench-not-used', 'Pgvector Scale Bench', 'USER', NOW(), TRUE)
       RETURNING id`,
      [benchEmail],
    );
    const userId = userRes.rows[0]!.id;

    let currentCount = 0;
    const results: Array<Awaited<ReturnType<typeof measureModalityAtScale>>> = [];

    for (const targetScale of SCALES) {
      const toInsert = targetScale - currentCount;
      await insertBatch(
        pool,
        userId,
        currentCount,
        toInsert,
        rng,
        plantedQueriesText,
        plantedQueriesImage,
      );
      currentCount = targetScale;

      await pool.query("ANALYZE item_reports");
      await pool.query("ANALYZE report_embedding_versions");

      const textRes = await measureModalityAtScale(pool, targetScale, "TEXT", textQueryLiterals);
      const imgRes = await measureModalityAtScale(pool, targetScale, "IMAGE", imageQueryLiterals);
      results.push(textRes, imgRes);
    }

    const storageRes = await pool.query<{
      table_total: string;
      text_hnsw: string;
      image_hnsw: string;
    }>(
      `SELECT
         pg_size_pretty(pg_total_relation_size('report_embedding_versions')) AS table_total,
         pg_size_pretty(pg_relation_size('idx_rev_text_minilm_hnsw')) AS text_hnsw,
         pg_size_pretty(pg_relation_size('idx_rev_image_clip_hnsw')) AS image_hnsw`,
    );

    const report = {
      seed: SEED,
      queriesPerScale: NUM_QUERIES,
      topK: TOP_K,
      note: "Synthetic unit-normalized vectors (384-dim TEXT, 512-dim IMAGE) on local PostgreSQL 16 + pgvector.",
      storageAt50k: storageRes.rows[0],
      benchmarks: results,
    };

    const outPath = path.resolve(
      process.cwd(),
      "../../services/ai/eval/scalability-results.json",
    );
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf-8");
    console.log(
      JSON.stringify(
        {
          seed: report.seed,
          storageAt50k: report.storageAt50k,
          summary: results.map((r) => ({
            candidateCount: r.candidateCount,
            modality: r.modality,
            plannerSummary: r.plannerSummary,
            meanLatencyMs: r.meanLatencyMs,
            p95LatencyMs: r.p95LatencyMs,
            recallAt50VsExact: r.recallAt50VsExact,
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await pool.query("DELETE FROM users WHERE email = $1", [benchEmail]);
    await closePool();
    await closeRedis();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
