import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type { ReportCategory, ReportType } from "@lostloop/shared";
import { getEnv } from "../config/env.js";
import { closeRedis } from "../config/redis.js";
import { runMigrations } from "../db/migrate.js";
import { closePool, getPool } from "../db/pool.js";
import {
  DEFAULT_RETRIEVAL_CONFIG,
  mergeMultimodalCandidates,
  type RawRetrievedCandidate,
} from "../services/matching/retrieval.js";

interface ExportedReport {
  report_id: string;
  report_type: ReportType;
  title: string;
  description: string;
  category: ReportCategory;
  brand: string | null;
  color: string | null;
  days_offset: number;
  distance_km: number;
  text_vector: number[];
  image_vector: number[] | null;
}

interface ExportedQuery extends ExportedReport {
  case_type: string;
  relevant_ids: string[];
}

interface ExportedCorpus {
  models: {
    text_provider: string;
    text_model: string;
    text_model_version: string;
    text_dimensions: number;
    image_provider: string | null;
    image_model: string | null;
    image_model_version: string | null;
    image_dimensions: number | null;
  };
  candidates: ExportedReport[];
  queries: ExportedQuery[];
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((v) => Number(v.toFixed(6))).join(",")}]`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx]!.toFixed(2));
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2));
}

async function main() {
  getEnv();
  await runMigrations();
  const pool = getPool();

  const inputPath =
    process.argv[2] ?? path.join(os.tmpdir(), "lostloop_held_out_vectors.json");
  const corpus = JSON.parse(fs.readFileSync(inputPath, "utf-8")) as ExportedCorpus;
  const evalEmail = "pgvector-eval@lostloop.local";

  await pool.query("DELETE FROM users WHERE email = $1", [evalEmail]);

  try {
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, email_verified_at, is_active)
       VALUES ($1, 'eval-not-used', 'Pgvector Eval Runner', 'USER', NOW(), TRUE)
       RETURNING id`,
      [evalEmail],
    );
    const userId = userRes.rows[0]!.id;

    // Map external string ID -> DB UUID
    const candUuidMap = new Map<string, string>();
    const baseDate = new Date("2026-12-01T00:00:00.000Z");

    for (const c of corpus.candidates) {
      const incident = new Date(baseDate.getTime() + c.days_offset * 86400_000)
        .toISOString()
        .slice(0, 10);
      const repRes = await pool.query<{ id: string }>(
        `INSERT INTO item_reports (
           user_id, report_type, title, description, category,
           item_brand, item_color, location_description, incident_date, status
         )
         VALUES ($1, 'FOUND', $2, $3, $4, $5, $6, 'Campus Eval Zone', $7, 'OPEN')
         RETURNING id`,
        [userId, c.title, c.description, c.category, c.brand, c.color, incident],
      );
      const dbId = repRes.rows[0]!.id;
      candUuidMap.set(c.report_id, dbId);

      await pool.query(
        `INSERT INTO report_embedding_versions (
           report_id, modality, provider, model, model_version, dimensions,
           content_hash, vector_data, status, is_active
         )
         VALUES ($1, 'TEXT', $2, $3, $4, $5, $6, $7::vector, 'READY', TRUE)`,
        [
          dbId,
          corpus.models.text_provider,
          corpus.models.text_model,
          corpus.models.text_model_version,
          corpus.models.text_dimensions,
          `eval-text-${c.report_id}`,
          toVectorLiteral(c.text_vector),
        ],
      );

      if (c.image_vector && corpus.models.image_model && corpus.models.image_dimensions) {
        await pool.query(
          `INSERT INTO report_embedding_versions (
             report_id, modality, provider, model, model_version, dimensions,
             content_hash, vector_data, status, is_active
           )
           VALUES ($1, 'IMAGE', $2, $3, $4, $5, $6, $7::vector, 'READY', TRUE)`,
          [
            dbId,
            corpus.models.image_provider ?? "huggingface_clip",
            corpus.models.image_model,
            corpus.models.image_model_version ?? "v1",
            corpus.models.image_dimensions,
            `eval-img-${c.report_id}`,
            toVectorLiteral(c.image_vector),
          ],
        );
      }
    }

    await pool.query("ANALYZE item_reports");
    await pool.query("ANALYZE report_embedding_versions");

    let textR10 = 0;
    let textR25 = 0;
    let textR50 = 0;
    let imgR10 = 0;
    let imgR25 = 0;
    let imgR50 = 0;
    let imgQueryCount = 0;
    let mergedR75 = 0;

    let discoveredTextOnly = 0;
    let discoveredImageOnly = 0;
    let discoveredBoth = 0;
    let missed = 0;

    const byCaseType: Record<
      string,
      { total: number; textOnly: number; imageOnly: number; both: number; missed: number }
    > = {};

    const textLatencies: number[] = [];
    const imageLatencies: number[] = [];
    const textCounts: number[] = [];
    const imageCounts: number[] = [];
    const mergedCounts: number[] = [];

    let sampleTextExplain: string[] = [];
    let sampleImageExplain: string[] = [];
    let sampleImageExplainForcedHnsw: string[] = [];

    for (let qi = 0; qi < corpus.queries.length; qi++) {
      const q = corpus.queries[qi]!;
      const relDbIds = new Set(
        q.relevant_ids.map((rid) => candUuidMap.get(rid)).filter((x): x is string => Boolean(x)),
      );

      const textVecLiteral = toVectorLiteral(q.text_vector);
      const t0 = performance.now();
      const textRes = await pool.query<RawRetrievedCandidate>(
        `SELECT
           r.id, r.report_type, r.category, r.item_brand, r.item_color,
           r.location_description, r.incident_date, v.content_hash,
           GREATEST(0, 1 - ((v.vector_data::vector(384)) <=> $1::vector(384))) AS text_similarity,
           NULL::double precision AS image_similarity,
           NULL::double precision AS distance_meters
         FROM item_reports r
         INNER JOIN report_embedding_versions v
           ON v.report_id = r.id
          AND v.modality = 'TEXT'
          AND v.is_active = TRUE
          AND v.status = 'READY'
         WHERE r.user_id = $2
           AND r.deleted_at IS NULL
           AND r.status = 'OPEN'
           AND r.report_type = 'FOUND'
           AND v.model = 'sentence-transformers/all-MiniLM-L6-v2'
           AND v.dimensions = 384
           AND v.model_version = $3
           AND (r.category = $4 OR r.category = 'OTHER' OR $4 = 'OTHER')
         ORDER BY (v.vector_data::vector(384)) <=> $1::vector(384) ASC
         LIMIT $5`,
        [
          textVecLiteral,
          userId,
          corpus.models.text_model_version,
          q.category,
          DEFAULT_RETRIEVAL_CONFIG.textCandidateLimit,
        ],
      );
      textLatencies.push(performance.now() - t0);
      textCounts.push(textRes.rows.length);

      let imageRows: RawRetrievedCandidate[] = [];
      if (q.image_vector && corpus.models.image_model) {
        imgQueryCount += 1;
        const imgVecLiteral = toVectorLiteral(q.image_vector);
        const t1 = performance.now();
        const imgRes = await pool.query<RawRetrievedCandidate>(
          `SELECT
             r.id, r.report_type, r.category, r.item_brand, r.item_color,
             r.location_description, r.incident_date, v.content_hash,
             NULL::double precision AS text_similarity,
             GREATEST(0, 1 - ((v.vector_data::vector(512)) <=> $1::vector(512))) AS image_similarity,
             NULL::double precision AS distance_meters
           FROM item_reports r
           INNER JOIN report_embedding_versions v
             ON v.report_id = r.id
            AND v.modality = 'IMAGE'
            AND v.is_active = TRUE
            AND v.status = 'READY'
           WHERE r.user_id = $2
             AND r.deleted_at IS NULL
             AND r.status = 'OPEN'
             AND r.report_type = 'FOUND'
             AND v.model = 'openai/clip-vit-base-patch32'
             AND v.dimensions = 512
             AND v.model_version = $3
             AND (r.category = $4 OR r.category = 'OTHER' OR $4 = 'OTHER')
           ORDER BY (v.vector_data::vector(512)) <=> $1::vector(512) ASC
           LIMIT $5`,
          [
            imgVecLiteral,
            userId,
            corpus.models.image_model_version ?? "v1",
            q.category,
            DEFAULT_RETRIEVAL_CONFIG.imageCandidateLimit,
          ],
        );
        imageLatencies.push(performance.now() - t1);
        imageRows = imgRes.rows;
        imageCounts.push(imageRows.length);

        if (sampleImageExplain.length === 0) {
          const expImg = await pool.query<{ "QUERY PLAN": string }>(
            `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
             SELECT r.id
             FROM item_reports r
             INNER JOIN report_embedding_versions v
               ON v.report_id = r.id
              AND v.modality = 'IMAGE'
              AND v.is_active = TRUE
              AND v.status = 'READY'
             WHERE r.user_id = $2
               AND r.deleted_at IS NULL
               AND r.status = 'OPEN'
               AND r.report_type = 'FOUND'
               AND v.model = 'openai/clip-vit-base-patch32'
               AND v.dimensions = 512
               AND v.model_version = $3
             ORDER BY (v.vector_data::vector(512)) <=> $1::vector(512) ASC
             LIMIT 50`,
            [imgVecLiteral, userId, corpus.models.image_model_version ?? "v1"],
          );
          sampleImageExplain = expImg.rows.map((r) => r["QUERY PLAN"]);

          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            await client.query("SET LOCAL enable_seqscan = off");
            const expForced = await client.query<{ "QUERY PLAN": string }>(
              `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
               SELECT r.id
               FROM item_reports r
               INNER JOIN report_embedding_versions v
                 ON v.report_id = r.id
                AND v.modality = 'IMAGE'
                AND v.is_active = TRUE
                AND v.status = 'READY'
               WHERE r.user_id = $2
                 AND r.deleted_at IS NULL
                 AND r.status = 'OPEN'
                 AND r.report_type = 'FOUND'
                 AND v.model = 'openai/clip-vit-base-patch32'
                 AND v.dimensions = 512
                 AND v.model_version = $3
               ORDER BY (v.vector_data::vector(512)) <=> $1::vector(512) ASC
               LIMIT 50`,
              [imgVecLiteral, userId, corpus.models.image_model_version ?? "v1"],
            );
            sampleImageExplainForcedHnsw = expForced.rows.map((r) => r["QUERY PLAN"]);
            await client.query("ROLLBACK");
          } finally {
            client.release();
          }
        }
      }

      if (sampleTextExplain.length === 0) {
        const expText = await pool.query<{ "QUERY PLAN": string }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
           SELECT r.id
           FROM item_reports r
           INNER JOIN report_embedding_versions v
             ON v.report_id = r.id
            AND v.modality = 'TEXT'
            AND v.is_active = TRUE
            AND v.status = 'READY'
           WHERE r.user_id = $2
             AND r.deleted_at IS NULL
             AND r.status = 'OPEN'
             AND r.report_type = 'FOUND'
             AND v.model = 'sentence-transformers/all-MiniLM-L6-v2'
             AND v.dimensions = 384
             AND v.model_version = $3
           ORDER BY (v.vector_data::vector(384)) <=> $1::vector(384) ASC
           LIMIT 50`,
          [textVecLiteral, userId, corpus.models.text_model_version],
        );
        sampleTextExplain = expText.rows.map((r) => r["QUERY PLAN"]);
      }

      const merged = mergeMultimodalCandidates(
        textRes.rows,
        imageRows,
        DEFAULT_RETRIEVAL_CONFIG.mergedCandidateLimit,
      );
      mergedCounts.push(merged.length);

      const tIds = textRes.rows.map((r) => r.id);
      const iIds = imageRows.map((r) => r.id);
      const mIds = merged.map((r) => r.id);

      const hasRel = (ids: string[]) => ids.some((id) => relDbIds.has(id));
      if (hasRel(tIds.slice(0, 10))) textR10 += 1;
      if (hasRel(tIds.slice(0, 25))) textR25 += 1;
      if (hasRel(tIds.slice(0, 50))) textR50 += 1;

      if (q.image_vector) {
        if (hasRel(iIds.slice(0, 10))) imgR10 += 1;
        if (hasRel(iIds.slice(0, 25))) imgR25 += 1;
        if (hasRel(iIds.slice(0, 50))) imgR50 += 1;
      }

      const bucket =
        byCaseType[q.case_type] ??
        (byCaseType[q.case_type] = {
          total: 0,
          textOnly: 0,
          imageOnly: 0,
          both: 0,
          missed: 0,
        });
      bucket.total += 1;

      const relMerged = merged.find((m) => relDbIds.has(m.id));
      if (relMerged && mIds.includes(relMerged.id)) {
        mergedR75 += 1;
        if (relMerged.retrievalSource === "TEXT_ONLY") {
          discoveredTextOnly += 1;
          bucket.textOnly += 1;
        } else if (relMerged.retrievalSource === "IMAGE_ONLY") {
          discoveredImageOnly += 1;
          bucket.imageOnly += 1;
        } else {
          discoveredBoth += 1;
          bucket.both += 1;
        }
      } else {
        missed += 1;
        bucket.missed += 1;
      }
    }

    const n = corpus.queries.length;
    const summary = {
      corpus: {
        queries: n,
        candidates: corpus.candidates.length,
        imageQueries: imgQueryCount,
        retrievalConfig: DEFAULT_RETRIEVAL_CONFIG,
      },
      recall: {
        textRecallAt10: Number((textR10 / n).toFixed(4)),
        textRecallAt25: Number((textR25 / n).toFixed(4)),
        textRecallAt50: Number((textR50 / n).toFixed(4)),
        imageRecallAt10: imgQueryCount > 0 ? Number((imgR10 / imgQueryCount).toFixed(4)) : 0,
        imageRecallAt25: imgQueryCount > 0 ? Number((imgR25 / imgQueryCount).toFixed(4)) : 0,
        imageRecallAt50: imgQueryCount > 0 ? Number((imgR50 / imgQueryCount).toFixed(4)) : 0,
        mergedRecallAt75: Number((mergedR75 / n).toFixed(4)),
      },
      discoveryBreakdown: {
        textOnlyPct: Number(((discoveredTextOnly / n) * 100).toFixed(2)),
        imageOnlyPct: Number(((discoveredImageOnly / n) * 100).toFixed(2)),
        bothPct: Number(((discoveredBoth / n) * 100).toFixed(2)),
        missedPct: Number(((missed / n) * 100).toFixed(2)),
        counts: {
          textOnly: discoveredTextOnly,
          imageOnly: discoveredImageOnly,
          both: discoveredBoth,
          missed,
        },
        byCaseType,
      },
      candidateCounts: {
        textMean: mean(textCounts),
        imageMean: mean(imageCounts),
        mergedMean: mean(mergedCounts),
      },
      latencyMs: {
        textMeanMs: mean(textLatencies),
        textP95Ms: percentile(textLatencies, 95),
        imageMeanMs: mean(imageLatencies),
        imageP95Ms: percentile(imageLatencies, 95),
      },
      queryPlans: {
        textDefaultPlanner: sampleTextExplain,
        imageDefaultPlanner: sampleImageExplain,
        imageForcedHnswPlanner: sampleImageExplainForcedHnsw,
      },
    };

    const outPath = path.resolve(
      process.cwd(),
      "../../services/ai/eval/pgvector-results.json",
    );
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2), "utf-8");
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.query("DELETE FROM users WHERE email = $1", [evalEmail]);
    await closePool();
    await closeRedis();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
