import type { PoolClient } from "pg";
import type { ReportCategory, ReportType } from "@lostloop/shared";
import { getPool } from "../../db/pool.js";

export const DEFAULT_RETRIEVAL_CONFIG = {
  textCandidateLimit: 50,
  imageCandidateLimit: 50,
  mergedCandidateLimit: 75,
} as const;

export type RetrievalSource = "TEXT_ONLY" | "IMAGE_ONLY" | "BOTH";

export interface RawRetrievedCandidate {
  id: string;
  report_type: ReportType;
  category: ReportCategory;
  item_brand: string | null;
  item_color: string | null;
  location_description: string;
  incident_date: Date | string;
  content_hash: string;
  text_similarity: number | null;
  image_similarity: number | null;
  distance_meters: number | null;
}

export interface MergedCandidate extends RawRetrievedCandidate {
  retrievalSource: RetrievalSource;
}

export function validateFiniteVector(vector: number[], expectedDims?: number): void {
  if (!Array.isArray(vector) || vector.length === 0) {
    throw new Error("Embedding vector must be a non-empty array");
  }
  if (expectedDims !== undefined && vector.length !== expectedDims) {
    throw new Error(`Expected ${expectedDims} dimensions, got ${vector.length}`);
  }
  for (let i = 0; i < vector.length; i++) {
    if (!Number.isFinite(vector[i])) {
      throw new Error(`Embedding vector contains non-finite value at index ${i}`);
    }
  }
}

export function mergeMultimodalCandidates(
  textCandidates: RawRetrievedCandidate[],
  imageCandidates: RawRetrievedCandidate[],
  mergedLimit: number = DEFAULT_RETRIEVAL_CONFIG.mergedCandidateLimit,
): MergedCandidate[] {
  const byId = new Map<string, MergedCandidate>();

  for (const c of textCandidates) {
    byId.set(c.id, {
      ...c,
      retrievalSource: "TEXT_ONLY",
    });
  }

  for (const c of imageCandidates) {
    const existing = byId.get(c.id);
    if (existing) {
      byId.set(c.id, {
        ...existing,
        image_similarity: c.image_similarity ?? existing.image_similarity,
        text_similarity: existing.text_similarity ?? c.text_similarity,
        retrievalSource: "BOTH",
      });
    } else {
      byId.set(c.id, {
        ...c,
        retrievalSource: "IMAGE_ONLY",
      });
    }
  }

  const merged = Array.from(byId.values());
  merged.sort((a, b) => {
    const aScore =
      Math.max(a.text_similarity ?? 0, a.image_similarity ?? 0) +
      (a.retrievalSource === "BOTH" ? 0.15 : 0);
    const bScore =
      Math.max(b.text_similarity ?? 0, b.image_similarity ?? 0) +
      (b.retrievalSource === "BOTH" ? 0.15 : 0);
    return bScore - aScore;
  });

  return merged.slice(0, Math.max(1, mergedLimit));
}

export async function stageAndActivateEmbedding(params: {
  reportId: string;
  modality: "TEXT" | "IMAGE";
  provider: string;
  model: string;
  modelVersion: string;
  dimensions: number;
  contentHash: string;
  vector: number[];
  vectorLiteral: string;
  client?: PoolClient;
}): Promise<string> {
  validateFiniteVector(params.vector, params.dimensions);

  const pool = getPool();
  const ownClient = !params.client;
  const client = params.client ?? (await pool.connect());

  try {
    if (ownClient) {
      await client.query("BEGIN");
    }

    // 1. Stage the new version with is_active = FALSE (never touches current active row yet)
    const stagedRes = await client.query<{ id: string }>(
      `INSERT INTO report_embedding_versions (
         report_id, modality, provider, model, model_version, dimensions,
         content_hash, vector_data, status, is_active, error_message
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector, 'STAGED', FALSE, NULL)
       ON CONFLICT (report_id, modality, model, model_version) DO UPDATE SET
         provider = EXCLUDED.provider,
         dimensions = EXCLUDED.dimensions,
         content_hash = EXCLUDED.content_hash,
         vector_data = EXCLUDED.vector_data,
         status = 'STAGED',
         error_message = NULL
       RETURNING id`,
      [
        params.reportId,
        params.modality,
        params.provider,
        params.model,
        params.modelVersion,
        params.dimensions,
        params.contentHash,
        params.vectorLiteral,
      ],
    );
    const stagedId = stagedRes.rows[0]!.id;

    // 2. Atomically deactivate previous active version for this (report_id, modality)
    await client.query(
      `UPDATE report_embedding_versions
       SET is_active = FALSE
       WHERE report_id = $1 AND modality = $2 AND is_active = TRUE AND id <> $3`,
      [params.reportId, params.modality, stagedId],
    );

    // 3. Activate the newly staged version
    await client.query(
      `UPDATE report_embedding_versions
       SET status = 'READY', is_active = TRUE
       WHERE id = $1`,
      [stagedId],
    );

    if (ownClient) {
      await client.query("COMMIT");
    }
    return stagedId;
  } catch (err) {
    if (ownClient) {
      await client.query("ROLLBACK");
    }
    throw err;
  } finally {
    if (ownClient) {
      client.release();
    }
  }
}

export async function deactivateActiveEmbedding(
  reportId: string,
  modality: "TEXT" | "IMAGE",
): Promise<void> {
  await getPool().query(
    `UPDATE report_embedding_versions
     SET is_active = FALSE
     WHERE report_id = $1 AND modality = $2 AND is_active = TRUE`,
    [reportId, modality],
  );
}

/**
 * Stages a READY embedding without changing the currently active model version.
 * Used for zero-downtime shadow backfill before controlled activation.
 */
export async function stageReadyEmbedding(params: {
  reportId: string;
  modality: "TEXT" | "IMAGE";
  provider: string;
  model: string;
  modelVersion: string;
  dimensions: number;
  contentHash: string;
  vector: number[];
  vectorLiteral: string;
}): Promise<string> {
  validateFiniteVector(params.vector, params.dimensions);
  const res = await getPool().query<{ id: string }>(
    `INSERT INTO report_embedding_versions (
       report_id, modality, provider, model, model_version, dimensions,
       content_hash, vector_data, status, is_active, error_message
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector, 'READY', FALSE, NULL)
     ON CONFLICT (report_id, modality, model, model_version) DO UPDATE SET
       provider = EXCLUDED.provider,
       dimensions = EXCLUDED.dimensions,
       content_hash = EXCLUDED.content_hash,
       vector_data = EXCLUDED.vector_data,
       status = 'READY',
       error_message = NULL
     RETURNING id`,
    [
      params.reportId,
      params.modality,
      params.provider,
      params.model,
      params.modelVersion,
      params.dimensions,
      params.contentHash,
      params.vectorLiteral,
    ],
  );
  return res.rows[0]!.id;
}

/**
 * Atomically activates a staged READY model version for all reports that have it,
 * preserving older versions with is_active = FALSE for instant rollback.
 */
export async function activateEmbeddingModelVersion(params: {
  modality: "TEXT" | "IMAGE";
  model: string;
  modelVersion: string;
}): Promise<{ activated: number }> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE report_embedding_versions cur
       SET is_active = FALSE
       FROM report_embedding_versions target
       WHERE cur.report_id = target.report_id
         AND cur.modality = $1
         AND cur.is_active = TRUE
         AND target.modality = $1
         AND target.model = $2
         AND target.model_version = $3
         AND target.status = 'READY'
         AND cur.id <> target.id`,
      [params.modality, params.model, params.modelVersion],
    );
    const actRes = await client.query(
      `UPDATE report_embedding_versions
       SET is_active = TRUE
       WHERE modality = $1
         AND model = $2
         AND model_version = $3
         AND status = 'READY'
         AND is_active = FALSE`,
      [params.modality, params.model, params.modelVersion],
    );
    await client.query("COMMIT");
    return { activated: actRes.rowCount ?? 0 };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
