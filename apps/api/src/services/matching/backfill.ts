import crypto from "node:crypto";
import type { ReportCategory } from "@lostloop/shared";
import { logger } from "../../config/logger.js";
import { getPool } from "../../db/pool.js";
import { getAiClient } from "../ai-client.js";
import { getStorageProvider } from "../storage/index.js";
import { stageAndActivateEmbedding, stageReadyEmbedding } from "./retrieval.js";

export interface BackfillOptions {
  targetModel: string;
  targetModelVersion: string;
  modality?: "TEXT" | "IMAGE" | "BOTH";
  batchSize?: number;
  activate?: boolean;
  delayMs?: number;
  cursorCreatedAt?: string | null;
}

export interface BackfillResult {
  scanned: number;
  staged: number;
  failed: number;
  nextCursor: string | null;
  hasMore: boolean;
}

interface ReportBackfillRow {
  id: string;
  report_type: string;
  title: string;
  description: string;
  category: ReportCategory;
  item_brand: string | null;
  item_color: string | null;
  location_description: string;
  incident_date: Date | string;
  has_geo: boolean;
  created_at: Date;
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? n : 0)).join(",")}]`;
}

function computeTextHash(r: ReportBackfillRow): string {
  const incidentDate =
    r.incident_date instanceof Date
      ? r.incident_date.toISOString().slice(0, 10)
      : String(r.incident_date).slice(0, 10);
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        reportType: r.report_type,
        title: r.title.trim(),
        description: r.description.trim(),
        category: r.category,
        itemBrand: r.item_brand,
        itemColor: r.item_color,
        locationDescription: r.location_description.trim(),
        incidentDate,
        hasGeo: r.has_geo,
        imageKeys: [],
      }),
    )
    .digest("hex");
}

/**
 * Resumable, keyset-paginated backfill for staging (is_active=FALSE) or activating
 * embeddings of a target model/version without loading the dataset into memory.
 */
export async function runControlledBackfill(options: BackfillOptions): Promise<BackfillResult> {
  const pool = getPool();
  const aiClient = getAiClient();
  const modality = options.modality ?? "BOTH";
  const batchSize = Math.max(1, Math.min(100, options.batchSize ?? 25));
  const activate = Boolean(options.activate);
  const delayMs = Math.max(0, options.delayMs ?? 0);

  const cursorFilter = options.cursorCreatedAt ? "AND r.created_at < $4::timestamptz" : "";
  const params: unknown[] = [options.targetModel, options.targetModelVersion, batchSize + 1];
  if (options.cursorCreatedAt) {
    params.push(options.cursorCreatedAt);
  }

  const res = await pool.query<ReportBackfillRow>(
    `SELECT r.id, r.report_type, r.title, r.description, r.category,
            r.item_brand, r.item_color, r.location_description, r.incident_date,
            (r.approximate_location IS NOT NULL) AS has_geo, r.created_at
     FROM item_reports r
     WHERE r.deleted_at IS NULL
       AND r.status = 'OPEN'
       ${cursorFilter}
       AND (
         (${modality === "TEXT" || modality === "BOTH" ? "TRUE" : "FALSE"} AND NOT EXISTS (
           SELECT 1 FROM report_embedding_versions v
           WHERE v.report_id = r.id AND v.modality = 'TEXT'
             AND v.model = $1 AND v.model_version = $2 AND v.status = 'READY'
         ))
         OR
         (${modality === "IMAGE" || modality === "BOTH" ? "TRUE" : "FALSE"} AND EXISTS (
           SELECT 1 FROM report_images ri WHERE ri.report_id = r.id
         ) AND NOT EXISTS (
           SELECT 1 FROM report_embedding_versions v
           WHERE v.report_id = r.id AND v.modality = 'IMAGE'
             AND v.model = $1 AND v.model_version = $2 AND v.status = 'READY'
         ))
       )
     ORDER BY r.created_at DESC
     LIMIT $3`,
    params,
  );

  const hasMore = res.rows.length > batchSize;
  const rows = res.rows.slice(0, batchSize);
  let staged = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      const stageFn = activate ? stageAndActivateEmbedding : stageReadyEmbedding;

      if (modality === "TEXT" || modality === "BOTH") {
        const textRes = await aiClient.embedText({
          title: row.title,
          description: row.description,
          category: row.category,
          itemBrand: row.item_brand,
          itemColor: row.item_color,
        });
        await stageFn({
          reportId: row.id,
          modality: "TEXT",
          provider: textRes.provider,
          model: textRes.model,
          modelVersion: textRes.modelVersion ?? options.targetModelVersion,
          dimensions: textRes.dimensions,
          contentHash: computeTextHash(row),
          vector: textRes.vector,
          vectorLiteral: toVectorLiteral(textRes.vector),
        });
      }

      if (modality === "IMAGE" || modality === "BOTH") {
        const imgs = await pool.query<{ storage_key: string; mime_type: string }>(
          `SELECT storage_key, mime_type FROM report_images
           WHERE report_id = $1 ORDER BY display_order ASC, created_at ASC`,
          [row.id],
        );
        if (imgs.rows.length > 0) {
          const vecs: number[][] = [];
          let lastRes: { provider: string; model: string; modelVersion?: string; dimensions: number } | null = null;
          for (const img of imgs.rows) {
            const buf = await getStorageProvider().readImage(img.storage_key);
            const ir = await aiClient.embedImage(buf, img.mime_type);
            vecs.push(ir.vector);
            lastRes = ir;
          }
          if (vecs.length > 0 && lastRes) {
            const dims = vecs[0]!.length;
            const pooled = new Array<number>(dims).fill(0);
            for (const v of vecs) {
              for (let i = 0; i < dims; i++) pooled[i]! += v[i]!;
            }
            const norm = Math.sqrt(pooled.reduce((a, b) => a + b * b, 0));
            const normalized = norm > 1e-12 ? pooled.map((v) => v / norm) : pooled;
            const imageHash = crypto
              .createHash("sha256")
              .update(imgs.rows.map((r) => r.storage_key).join("|"))
              .digest("hex");

            await stageFn({
              reportId: row.id,
              modality: "IMAGE",
              provider: lastRes.provider,
              model: lastRes.model,
              modelVersion: lastRes.modelVersion ?? options.targetModelVersion,
              dimensions: dims,
              contentHash: imageHash,
              vector: normalized,
              vectorLiteral: toVectorLiteral(normalized),
            });
          }
        }
      }

      staged += 1;
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    } catch (err) {
      failed += 1;
      logger.warn({ err, reportId: row.id, model: options.targetModel }, "Controlled backfill failed for report");
    }
  }

  const lastRow = rows[rows.length - 1];
  return {
    scanned: rows.length,
    staged,
    failed,
    nextCursor: lastRow ? lastRow.created_at.toISOString() : null,
    hasMore,
  };
}
