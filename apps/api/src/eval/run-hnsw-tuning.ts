import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { getEnv } from "../config/env.js";
import { closeRedis } from "../config/redis.js";
import { runMigrations } from "../db/migrate.js";
import { closePool, getPool } from "../db/pool.js";
import { assertMonotonicRecalls, computeRecallAtK, mean, percentile } from "./metrics.js";

const SEED = 20261220;
const SCALES = [520, 10_000, 50_000] as const;
const NUM_QUERIES = 20;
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

interface TuningConfig {
  label: string;
  efSearch: number;
  iterativeScan: "off" | "relaxed_order" | "strict_order" | null;
  exact?: boolean;
}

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

function summarizePlan(planLines: string[]) {
  const scanLines = planLines
    .filter((l) => /Index Scan|Bitmap Index Scan|Seq Scan|Parallel Seq Scan/i.test(l))
    .map((l) => l.trim())
    .slice(0, 3);
  const hnswSelected = planLines.some((l) =>
    /idx_rev_(text_minilm|image_clip)_hnsw/i.test(l),
  );
  const filterLine = planLines.find((l) => /Rows Removed by (?:Join )?Filter:/i.test(l))?.trim() ?? null;
  const buffersLine = planLines.find((l) => /Buffers:/i.test(l))?.trim() ?? null;
  return {
    plannerSummary: scanLines.join(" | "),
    hnswSelected,
    filterLine,
    buffersLine,
  };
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
      textHashes.push(`tune-text-${idx}`);
      imgHashes.push(`tune-img-${idx}`);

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
       SELECT $1, 'FOUND', u.title, 'Synthetic HNSW tuning item', u.category,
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

function buildPrefilteredSql(
  modality: "TEXT" | "IMAGE",
  dims: number,
  model: string,
  modelVersion: string,
  category: string,
): string {
  const orderExpr = `(v.vector_data::vector(${dims})) <=> $1::vector(${dims})`;
  const branch = (catFilter: string) => `
    SELECT v.report_id AS id, (${orderExpr}) AS dist
    FROM report_embedding_versions v
    WHERE v.modality = '${modality}'
      AND v.is_active = TRUE
      AND v.status = 'READY'
      AND v.report_status = 'OPEN'
      AND v.deleted_at IS NULL
      AND v.report_type = 'FOUND'
      AND v.model = '${model}'
      AND v.model_version = '${modelVersion}'
      AND ${catFilter}
    ORDER BY ${orderExpr} ASC
    LIMIT 50
  `;
  if (category !== "OTHER") {
    return `
      SELECT id FROM (
        (${branch(`v.category = '${category}'`)})
        UNION ALL
        (${branch(`v.category = 'OTHER'`)})
      ) combined
      ORDER BY dist ASC
      LIMIT 50
    `;
  }
  return `
    SELECT v.report_id AS id
    FROM report_embedding_versions v
    WHERE v.modality = '${modality}'
      AND v.is_active = TRUE
      AND v.status = 'READY'
      AND v.report_status = 'OPEN'
      AND v.deleted_at IS NULL
      AND v.report_type = 'FOUND'
      AND v.model = '${model}'
      AND v.model_version = '${modelVersion}'
    ORDER BY ${orderExpr} ASC
    LIMIT 50
  `;
}

async function getExactTop10AndMeasure(
  pool: ReturnType<typeof getPool>,
  scale: number,
  modality: "TEXT" | "IMAGE",
  sqlForCat: (cat: string) => string,
  queries: string[],
) {
  const exactLists: string[][] = [];
  const latencies: number[] = [];
  let samplePlan: string[] = [];
  const client = await pool.connect();
  try {
    for (let qi = 0; qi < queries.length; qi++) {
      const vecLit = queries[qi]!;
      const cat = CATEGORIES[qi % CATEGORIES.length]!;
      const qSql = sqlForCat(cat);
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL enable_indexscan = off");
      await client.query("SET LOCAL enable_bitmapscan = off");
      const t0 = performance.now();
      const res = await client.query<{ id: string }>(qSql, [vecLit]);
      latencies.push(performance.now() - t0);
      if (qi === 0) {
        const expRes = await client.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${qSql}`,
          [vecLit],
        );
        samplePlan = expRes.rows.map((r) => r["QUERY PLAN"]);
      }
      await client.query("ROLLBACK");
      if (res.rows.length < 10) {
        throw new Error(`Exact ground truth for query ${qi} returned <10 rows (${res.rows.length})`);
      }
      exactLists.push(res.rows.slice(0, 10).map((r) => r.id));
    }
  } finally {
    client.release();
  }
  const planInfo = summarizePlan(samplePlan);
  return {
    exactLists,
    measurement: {
      scale,
      modality,
      configuration: "exact (seq scan)",
      efSearch: 0,
      iterativeScan: "exact",
      numQueries: queries.length,
      meanLatencyMs: mean(latencies),
      p50LatencyMs: percentile(latencies, 50),
      p95LatencyMs: percentile(latencies, 95),
      recallAt10: 1,
      recallAt25: 1,
      recallAt50: 1,
      ...planInfo,
      explainAnalyze: samplePlan,
    },
  };
}

async function measureConfig(
  pool: ReturnType<typeof getPool>,
  scale: number,
  modality: "TEXT" | "IMAGE",
  sqlForCat: (cat: string) => string,
  queries: string[],
  exactTop10ByQuery: string[][],
  cfg: TuningConfig,
) {
  const latencies: number[] = [];
  const r10s: number[] = [];
  const r25s: number[] = [];
  const r50s: number[] = [];
  let samplePlan: string[] = [];

  const client = await pool.connect();
  try {
    for (let qi = 0; qi < queries.length; qi++) {
      const vecLit = queries[qi]!;
      const cat = CATEGORIES[qi % CATEGORIES.length]!;
      const qSql = sqlForCat(cat);

      await client.query("BEGIN READ ONLY");
      await client.query(`SET LOCAL hnsw.ef_search = ${cfg.efSearch}`);
      if (cfg.iterativeScan !== null) {
        await client.query(`SET LOCAL hnsw.iterative_scan = ${cfg.iterativeScan}`);
      }

      const t0 = performance.now();
      const res = await client.query<{ id: string }>(qSql, [vecLit]);
      latencies.push(performance.now() - t0);

      if (qi === 0) {
        const expRes = await client.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${qSql}`,
          [vecLit],
        );
        samplePlan = expRes.rows.map((r) => r["QUERY PLAN"]);
      }

      await client.query("ROLLBACK");

      const approxIds = res.rows.map((r) => r.id);
      const groundTruthIds = exactTop10ByQuery[qi]!;

      const r10 = computeRecallAtK(approxIds, groundTruthIds, 10);
      const r25 = computeRecallAtK(approxIds, groundTruthIds, 25);
      const r50 = computeRecallAtK(approxIds, groundTruthIds, 50);
      assertMonotonicRecalls(r10, r25, r50);

      r10s.push(r10);
      r25s.push(r25);
      r50s.push(r50);
    }
  } finally {
    client.release();
  }

  const planInfo = summarizePlan(samplePlan);
  const aggR10 = Number((r10s.reduce((a, b) => a + b, 0) / r10s.length).toFixed(4));
  const aggR25 = Number((r25s.reduce((a, b) => a + b, 0) / r25s.length).toFixed(4));
  const aggR50 = Number((r50s.reduce((a, b) => a + b, 0) / r50s.length).toFixed(4));
  assertMonotonicRecalls(aggR10, aggR25, aggR50);

  return {
    scale,
    modality,
    configuration: cfg.label,
    efSearch: cfg.efSearch,
    iterativeScan: cfg.iterativeScan ?? "unsupported",
    numQueries: queries.length,
    meanLatencyMs: mean(latencies),
    p50LatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    recallAt10: aggR10,
    recallAt25: aggR25,
    recallAt50: aggR50,
    ...planInfo,
    explainAnalyze: samplePlan,
  };
}

async function main() {
  getEnv();
  await runMigrations();
  const pool = getPool();

  const pgVersion = (await pool.query<{ version: string }>("SELECT version()")).rows[0]!.version;
  const extensions = (
    await pool.query<{ extname: string; extversion: string }>(
      "SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'postgis') ORDER BY extname",
    )
  ).rows;
  // Load pgvector shared library on a dedicated connection so hnsw.* GUCs appear in pg_settings
  const inspectClient = await pool.connect();
  let hnswSettings: Array<{ name: string; setting: string; min_val: string | null; max_val: string | null; short_desc: string }> = [];
  try {
    await inspectClient.query("SELECT '[1,2,3]'::vector");
    hnswSettings = (
      await inspectClient.query<{ name: string; setting: string; min_val: string | null; max_val: string | null; short_desc: string }>(
        "SELECT name, setting, min_val, max_val, short_desc FROM pg_settings WHERE name LIKE 'hnsw%' ORDER BY name",
      )
    ).rows;
  } finally {
    inspectClient.release();
  }
  const indexes = (
    await pool.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'report_embedding_versions' ORDER BY indexname",
    )
  ).rows;

  const hasIterativeScan = hnswSettings.some((s) => s.name === "hnsw.iterative_scan");
  console.log("PostgreSQL:", pgVersion);
  console.log("Extensions:", extensions);
  console.log("HNSW Settings:", hnswSettings);
  console.log("Indexes:", indexes);

  const benchEmail = "pgvector-hnsw-tuning@lostloop.local";
  const rng = mulberry32(SEED);
  const plantedQueriesText = Array.from({ length: NUM_QUERIES }, () => randomUnitVector(rng, 384));
  const plantedQueriesImage = Array.from({ length: NUM_QUERIES }, () => randomUnitVector(rng, 512));
  const textQueryLiterals = plantedQueriesText.map(toVectorLiteral);
  const imageQueryLiterals = plantedQueriesImage.map(toVectorLiteral);

  await pool.query("DELETE FROM users WHERE email = $1", [benchEmail]);

  try {
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, email_verified_at, is_active)
       VALUES ($1, 'bench-not-used', 'Pgvector HNSW Tuning', 'USER', NOW(), TRUE)
       RETURNING id`,
      [benchEmail],
    );
    const userId = userRes.rows[0]!.id;

    let currentCount = 0;
    const allMeasurements: Array<Awaited<ReturnType<typeof measureConfig>>> = [];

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

      const configs: TuningConfig[] =
        targetScale === 520
          ? [{ label: "ef_search=40 (baseline)", efSearch: 40, iterativeScan: hasIterativeScan ? "off" : null }]
          : [
              { label: "ef_search=40 (baseline)", efSearch: 40, iterativeScan: hasIterativeScan ? "off" : null },
              { label: "ef_search=100", efSearch: 100, iterativeScan: hasIterativeScan ? "off" : null },
              { label: "ef_search=200", efSearch: 200, iterativeScan: hasIterativeScan ? "off" : null },
              { label: "ef_search=400", efSearch: 400, iterativeScan: hasIterativeScan ? "off" : null },
              ...(hasIterativeScan
                ? [
                    { label: "ef_search=200 + iterative=relaxed_order", efSearch: 200, iterativeScan: "relaxed_order" as const },
                    { label: "ef_search=400 + iterative=relaxed_order", efSearch: 400, iterativeScan: "relaxed_order" as const },
                  ]
                : []),
            ];

      for (const modality of ["TEXT", "IMAGE"] as const) {
        const isText = modality === "TEXT";
        const dims = isText ? 384 : 512;
        const model = isText ? "sentence-transformers/all-MiniLM-L6-v2" : "openai/clip-vit-base-patch32";
        const modelVersion = isText ? "all-MiniLM-L6-v2@v1" : "clip-vit-base-patch32@v1";
        const queries = isText ? textQueryLiterals : imageQueryLiterals;

        const sqlForCat = (cat: string) =>
          buildPrefilteredSql(modality, dims, model, modelVersion, cat);

        const { exactLists, measurement: exactMeas } = await getExactTop10AndMeasure(
          pool,
          targetScale,
          modality,
          sqlForCat,
          queries,
        );
        allMeasurements.push(exactMeas);
        console.log(
          `[${targetScale}][${modality}][${exactMeas.configuration}] R@10=${exactMeas.recallAt10} R@25=${exactMeas.recallAt25} R@50=${exactMeas.recallAt50} mean=${exactMeas.meanLatencyMs}ms p50=${exactMeas.p50LatencyMs}ms p95=${exactMeas.p95LatencyMs}ms hnsw=${exactMeas.hnswSelected}`,
        );
        for (const cfg of configs) {
          const m = await measureConfig(pool, targetScale, modality, sqlForCat, queries, exactLists, cfg);
          allMeasurements.push(m);
          console.log(
            `[${targetScale}][${modality}][${cfg.label}] R@10=${m.recallAt10} R@25=${m.recallAt25} R@50=${m.recallAt50} mean=${m.meanLatencyMs}ms p50=${m.p50LatencyMs}ms p95=${m.p95LatencyMs}ms hnsw=${m.hnswSelected}`,
          );
        }
      }
    }

    const out = {
      environment: { pgVersion, extensions, hnswSettings, indexes },
      seed: SEED,
      queriesPerScale: NUM_QUERIES,
      measurements: allMeasurements,
    };
    const outPath = path.resolve(process.cwd(), "../../services/ai/eval/hnsw-tuning-results.json");
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2), "utf-8");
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
