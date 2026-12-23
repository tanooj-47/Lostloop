import crypto from "node:crypto";
import type {
  MatchExplanation,
  MatchItem,
  MatchStatus,
  PaginatedMatches,
  PublicItemReport,
  ReportCategory,
  ReportImageInfo,
  ReportStatus,
  ReportType,
  UserRole,
} from "@lostloop/shared";
import { getEnv } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { recordNotificationEvent } from "../notifications/notification.service.js";
import { enqueueNotificationOutboxBatch } from "../notifications/queue.js";
import { getPool } from "../../db/pool.js";
import { AppError } from "../../errors/app-error.js";
import { canActAsStaffOnTarget } from "../../utils/demo-isolation.js";
import { getAiClient } from "../ai-client.js";
import { getStorageProvider } from "../storage/index.js";
import {
  DEFAULT_RETRIEVAL_CONFIG,
  deactivateActiveEmbedding,
  mergeMultimodalCandidates,
  stageAndActivateEmbedding,
  type MergedCandidate,
  type RawRetrievedCandidate,
} from "./retrieval.js";
import { ALGORITHM_VERSION, scoreMatchCandidate } from "./scoring.js";

interface ReportForMatchingRow {
  id: string;
  user_id: string;
  report_type: ReportType;
  title: string;
  description: string;
  category: ReportCategory;
  item_brand: string | null;
  item_color: string | null;
  location_description: string;
  incident_date: Date | string;
  status: ReportStatus;
  has_geo: boolean;
}

interface PrimaryImageRow {
  id: string;
  storage_key: string;
  mime_type: string;
}

interface EmbeddingVersionRow {
  id: string;
  modality: "TEXT" | "IMAGE";
  provider: string;
  model: string;
  model_version: string;
  dimensions: number;
  content_hash: string;
  vector_text: string;
}

type CandidateRow = RawRetrievedCandidate;

interface MatchJoinedRow {
  id: string;
  lost_report_id: string;
  found_report_id: string;
  text_score: number;
  image_score: number | null;
  category_score: number;
  attribute_score: number | null;
  geo_score: number | null;
  temporal_score: number;
  relevance_score: number;
  algorithm_version: string;
  explanations: MatchExplanation[];
  missing_signals: string[];
  status: MatchStatus;
  created_at: Date;
  updated_at: Date;

  lost_user_id: string;
  lost_title: string;
  lost_description: string;
  lost_category: ReportCategory;
  lost_brand: string | null;
  lost_color: string | null;
  lost_location: string;
  lost_incident_date: Date | string;
  lost_status: ReportStatus;
  lost_created_at: Date;
  lost_updated_at: Date;

  found_user_id: string;
  found_title: string;
  found_description: string;
  found_category: ReportCategory;
  found_brand: string | null;
  found_color: string | null;
  found_location: string;
  found_incident_date: Date | string;
  found_status: ReportStatus;
  found_created_at: Date;
  found_updated_at: Date;
}

function formatDate(val: Date | string): string {
  return val instanceof Date ? val.toISOString().slice(0, 10) : String(val).slice(0, 10);
}

function toVectorLiteral(vec: number[]): string {
  return `[${vec.map((n) => (Number.isFinite(n) ? n : 0)).join(",")}]`;
}

function computeContentHash(
  report: ReportForMatchingRow,
  imageKeys: string[],
): string {
  const payload = JSON.stringify({
    reportType: report.report_type,
    title: report.title.trim(),
    description: report.description.trim(),
    category: report.category,
    itemBrand: report.item_brand,
    itemColor: report.item_color,
    locationDescription: report.location_description.trim(),
    incidentDate: formatDate(report.incident_date),
    hasGeo: report.has_geo,
    imageKeys: [...imageKeys].sort(),
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

async function fetchImagesMap(reportIds: string[]): Promise<Map<string, ReportImageInfo[]>> {
  const map = new Map<string, ReportImageInfo[]>();
  if (reportIds.length === 0) return map;

  const res = await getPool().query<{
    id: string;
    report_id: string;
    mime_type: string;
    file_size: number;
    display_order: number;
    created_at: Date;
  }>(
    `SELECT id, report_id, mime_type, file_size, display_order, created_at
     FROM report_images
     WHERE report_id = ANY($1::uuid[])
     ORDER BY display_order ASC, created_at ASC`,
    [reportIds],
  );

  for (const row of res.rows) {
    const arr = map.get(row.report_id) ?? [];
    arr.push({
      id: row.id,
      reportId: row.report_id,
      mimeType: row.mime_type,
      fileSize: row.file_size,
      displayOrder: row.display_order,
      url: `/api/v1/reports/${row.report_id}/images/${row.id}`,
      createdAt: row.created_at.toISOString(),
    });
    map.set(row.report_id, arr);
  }
  return map;
}

const MATCH_SELECT_SQL = `
  SELECT
    m.id, m.lost_report_id, m.found_report_id,
    m.text_score, m.image_score, m.category_score, m.attribute_score,
    m.geo_score, m.temporal_score, m.relevance_score, m.algorithm_version,
    m.explanations, m.missing_signals, m.status, m.created_at, m.updated_at,

    lr.user_id AS lost_user_id, lr.title AS lost_title, lr.description AS lost_description,
    lr.category AS lost_category, lr.item_brand AS lost_brand, lr.item_color AS lost_color,
    lr.location_description AS lost_location, lr.incident_date AS lost_incident_date,
    lr.status AS lost_status, lr.created_at AS lost_created_at, lr.updated_at AS lost_updated_at,

    fr.user_id AS found_user_id, fr.title AS found_title, fr.description AS found_description,
    fr.category AS found_category, fr.item_brand AS found_brand, fr.item_color AS found_color,
    fr.location_description AS found_location, fr.incident_date AS found_incident_date,
    fr.status AS found_status, fr.created_at AS found_created_at, fr.updated_at AS found_updated_at
  FROM report_matches m
  INNER JOIN item_reports lr ON lr.id = m.lost_report_id AND lr.deleted_at IS NULL
  INNER JOIN item_reports fr ON fr.id = m.found_report_id AND fr.deleted_at IS NULL
`;

function mapMatchRow(
  row: MatchJoinedRow,
  actor: { userId: string; role: UserRole },
  imagesMap: Map<string, ReportImageInfo[]>,
): MatchItem {
  const lostReport: PublicItemReport = {
    id: row.lost_report_id,
    reportType: "LOST",
    title: row.lost_title,
    description: row.lost_description,
    category: row.lost_category,
    itemBrand: row.lost_brand,
    itemColor: row.lost_color,
    locationDescription: row.lost_location,
    incidentDate: formatDate(row.lost_incident_date),
    status: row.lost_status,
    images: imagesMap.get(row.lost_report_id) ?? [],
    isOwner: row.lost_user_id === actor.userId,
    createdAt: row.lost_created_at.toISOString(),
    updatedAt: row.lost_updated_at.toISOString(),
  };

  const foundReport: PublicItemReport = {
    id: row.found_report_id,
    reportType: "FOUND",
    title: row.found_title,
    description: row.found_description,
    category: row.found_category,
    itemBrand: row.found_brand,
    itemColor: row.found_color,
    locationDescription: row.found_location,
    incidentDate: formatDate(row.found_incident_date),
    status: row.found_status,
    images: imagesMap.get(row.found_report_id) ?? [],
    isOwner: row.found_user_id === actor.userId,
    createdAt: row.found_created_at.toISOString(),
    updatedAt: row.found_updated_at.toISOString(),
  };

  const perspective =
    row.lost_user_id === actor.userId
      ? "LOST_OWNER"
      : row.found_user_id === actor.userId
        ? "FOUND_OWNER"
        : "STAFF";

  return {
    id: row.id,
    lostReport,
    foundReport,
    perspective,
    scores: {
      textScore: Number(row.text_score),
      imageScore: row.image_score !== null ? Number(row.image_score) : null,
      categoryScore: Number(row.category_score),
      attributeScore: row.attribute_score !== null ? Number(row.attribute_score) : null,
      geoScore: row.geo_score !== null ? Number(row.geo_score) : null,
      temporalScore: Number(row.temporal_score),
    },
    relevanceScore: Number(row.relevance_score),
    algorithmVersion: row.algorithm_version,
    explanations: Array.isArray(row.explanations) ? row.explanations : [],
    missingSignals: Array.isArray(row.missing_signals) ? row.missing_signals : [],
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function runHnswScopedQuery<T extends object>(
  sql: string,
  params: unknown[],
): Promise<T[]> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL hnsw.ef_search = 400");
    await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    const res = await client.query<T>(sql, params);
    await client.query("COMMIT");
    return res.rows;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const VALID_CATEGORIES = new Set<ReportCategory>([
  "ELECTRONICS",
  "DOCUMENTS",
  "KEYS",
  "WALLET_BAG",
  "CLOTHING",
  "ACCESSORIES",
  "BOOKS",
  "OTHER",
]);

function buildPrefilteredModalityQuery(opts: {
  modality: "TEXT" | "IMAGE";
  useHnsw: boolean;
  dims: number;
  modelLiteral: string;
  category: ReportCategory;
  oppositeType: ReportType;
}): string {
  const { modality, useHnsw, dims, modelLiteral, category, oppositeType } = opts;
  const safeOppositeType: ReportType = oppositeType === "FOUND" ? "FOUND" : "LOST";
  const orderExpr = useHnsw
    ? `(v.vector_data::vector(${dims})) <=> $1::vector(${dims})`
    : "v.vector_data <=> $1::vector";
  const simCol =
    modality === "TEXT"
      ? `GREATEST(0, 1 - (dist)) AS text_similarity, NULL::double precision AS image_similarity`
      : `NULL::double precision AS text_similarity, GREATEST(0, 1 - (dist)) AS image_similarity`;

  const baseSelect = (catFilter: string, limitIdx: string) => `
    SELECT
      r.id, r.report_type, r.category, r.item_brand, r.item_color,
      r.location_description, r.incident_date, v.content_hash,
      (${orderExpr}) AS dist,
      CASE
        WHEN r.approximate_location IS NOT NULL AND src.approximate_location IS NOT NULL
        THEN ST_Distance(r.approximate_location, src.approximate_location)
        ELSE NULL
      END AS distance_meters
    FROM report_embedding_versions v
    INNER JOIN item_reports r ON r.id = v.report_id
    CROSS JOIN (SELECT approximate_location FROM item_reports WHERE id = $2) src
    WHERE v.report_id <> $2
      AND v.modality = '${modality}'
      AND v.is_active = TRUE
      AND v.status = 'READY'
      AND v.report_status = 'OPEN'
      AND v.deleted_at IS NULL
      AND v.report_type = '${safeOppositeType}'
      AND r.deleted_at IS NULL
      AND r.status = 'OPEN'
      AND ${
        useHnsw
          ? `v.model = '${modelLiteral}' AND v.model_version = $4`
          : `v.dimensions = $3 AND v.model = $5 AND v.model_version = $6`
      }
      AND ${catFilter}
    ORDER BY ${orderExpr} ASC
    LIMIT ${limitIdx}
  `;

  const safeCat = VALID_CATEGORIES.has(category) ? category : "OTHER";
  const limitIdx = useHnsw ? "$3" : "$7";

  if (useHnsw && safeCat !== "OTHER") {
    return `
      SELECT id, report_type, category, item_brand, item_color,
             location_description, incident_date, content_hash,
             ${simCol}, distance_meters
      FROM (
        (${baseSelect(`v.category = '${safeCat}'`, limitIdx)})
        UNION ALL
        (${baseSelect(`v.category = 'OTHER'`, limitIdx)})
      ) combined
      ORDER BY dist ASC
      LIMIT ${limitIdx}
    `;
  }

  const fallbackCatFilter = useHnsw
    ? "TRUE"
    : `(r.category = $4 OR r.category = 'OTHER' OR $4 = 'OTHER')`;

  return `
    SELECT id, report_type, category, item_brand, item_color,
           location_description, incident_date, content_hash,
           ${simCol}, distance_meters
    FROM (${baseSelect(fallbackCatFilter, limitIdx)}) single_branch
    ORDER BY dist ASC
    LIMIT ${limitIdx}
  `;
}

export async function retrieveMultimodalCandidates(params: {
  reportId: string;
  reportType: ReportType;
  category: ReportCategory;
  textVectorText: string | null;
  textDimensions: number | null;
  textModel: string | null;
  textModelVersion: string | null;
  imageVectorText: string | null;
  imageDimensions: number | null;
  imageModel: string | null;
  imageModelVersion: string | null;
  textLimit?: number;
  imageLimit?: number;
  mergedLimit?: number;
}): Promise<{
  textCandidates: CandidateRow[];
  imageCandidates: CandidateRow[];
  mergedCandidates: MergedCandidate[];
}> {
  const pool = getPool();
  const {
    reportId,
    reportType,
    category,
    textVectorText,
    textDimensions,
    textModel,
    textModelVersion,
    imageVectorText,
    imageDimensions,
    imageModel,
    imageModelVersion,
  } = params;
  const textLimit = params.textLimit ?? DEFAULT_RETRIEVAL_CONFIG.textCandidateLimit;
  const imageLimit = params.imageLimit ?? DEFAULT_RETRIEVAL_CONFIG.imageCandidateLimit;
  const mergedLimit = params.mergedLimit ?? DEFAULT_RETRIEVAL_CONFIG.mergedCandidateLimit;

  const oppositeType: ReportType = reportType === "LOST" ? "FOUND" : "LOST";
  const hasTextVec = Boolean(textVectorText && textDimensions && textModel && textModelVersion);
  const hasImageVec = Boolean(imageVectorText && imageDimensions && imageModel && imageModelVersion);

  let textCandidates: CandidateRow[] = [];
  if (hasTextVec) {
    const useTextHnsw =
      (textDimensions === 384 && textModel === "sentence-transformers/all-MiniLM-L6-v2") ||
      (textDimensions === 512 && textModel === "@cf/google/embeddinggemma-2");
    const textSql = buildPrefilteredModalityQuery({
      modality: "TEXT",
      useHnsw: useTextHnsw,
      dims: textDimensions!,
      modelLiteral: textModel!,
      category,
      oppositeType,
    });
    const textParams = useTextHnsw
      ? [textVectorText, reportId, textLimit, textModelVersion]
      : [
          textVectorText,
          reportId,
          textDimensions,
          category,
          textModel,
          textModelVersion,
          textLimit,
        ];

    textCandidates = await runHnswScopedQuery<CandidateRow>(textSql, textParams);
  }

  let imageCandidates: CandidateRow[] = [];
  if (hasImageVec) {
    const useImageHnsw =
      imageDimensions === 512 &&
      (imageModel === "openai/clip-vit-base-patch32" ||
        imageModel === "@cf/google/embeddinggemma-2");
    const imgSql = buildPrefilteredModalityQuery({
      modality: "IMAGE",
      useHnsw: useImageHnsw,
      dims: 512,
      modelLiteral: imageModel!,
      category,
      oppositeType,
    });
    const imgParams = useImageHnsw
      ? [imageVectorText, reportId, imageLimit, imageModelVersion]
      : [
          imageVectorText,
          reportId,
          imageDimensions,
          category,
          imageModel,
          imageModelVersion,
          imageLimit,
        ];

    imageCandidates = await runHnswScopedQuery<CandidateRow>(imgSql, imgParams);
  }

  const mergedCandidates = mergeMultimodalCandidates(
    textCandidates,
    imageCandidates,
    mergedLimit,
  );

  // Fill complementary similarity for candidates discovered by a single modality
  if (mergedCandidates.length > 0 && hasTextVec) {
    const missingTextIds = mergedCandidates
      .filter((c) => c.text_similarity === null)
      .map((c) => c.id);
    if (missingTextIds.length > 0) {
      const fillTextRes = await pool.query<{ report_id: string; similarity: number }>(
        `SELECT v.report_id,
                GREATEST(0, 1 - (v.vector_data <=> $1::vector)) AS similarity
         FROM report_embedding_versions v
         WHERE v.report_id = ANY($2::uuid[])
           AND v.modality = 'TEXT'
           AND v.is_active = TRUE
           AND v.status = 'READY'
           AND v.dimensions = $3
           AND v.model = $4
           AND v.model_version = $5`,
        [textVectorText, missingTextIds, textDimensions, textModel, textModelVersion],
      );
      const fillMap = new Map(fillTextRes.rows.map((r) => [r.report_id, Number(r.similarity)]));
      for (const cand of mergedCandidates) {
        if (cand.text_similarity === null && fillMap.has(cand.id)) {
          cand.text_similarity = fillMap.get(cand.id)!;
        }
      }
    }
  }

  if (mergedCandidates.length > 0 && hasImageVec) {
    const missingImageIds = mergedCandidates
      .filter((c) => c.image_similarity === null)
      .map((c) => c.id);
    if (missingImageIds.length > 0) {
      const fillImgRes = await pool.query<{ report_id: string; similarity: number }>(
        `SELECT v.report_id,
                GREATEST(0, 1 - (v.vector_data <=> $1::vector)) AS similarity
         FROM report_embedding_versions v
         WHERE v.report_id = ANY($2::uuid[])
           AND v.modality = 'IMAGE'
           AND v.is_active = TRUE
           AND v.status = 'READY'
           AND v.dimensions = $3
           AND v.model = $4
           AND v.model_version = $5`,
        [imageVectorText, missingImageIds, imageDimensions, imageModel, imageModelVersion],
      );
      const fillMap = new Map(fillImgRes.rows.map((r) => [r.report_id, Number(r.similarity)]));
      for (const cand of mergedCandidates) {
        if (cand.image_similarity === null && fillMap.has(cand.id)) {
          cand.image_similarity = fillMap.get(cand.id)!;
        }
      }
    }
  }

  return { textCandidates, imageCandidates, mergedCandidates };
}

export async function processReportMatching(
  reportId: string,
  options?: {
    force?: boolean;
    skipNotifications?: boolean;
    modality?: "TEXT" | "IMAGE" | "BOTH";
    textLimit?: number;
    imageLimit?: number;
    mergedLimit?: number;
  },
): Promise<{ processed: boolean; matchesUpserted: number }> {
  const pool = getPool();
  const env = getEnv();
  const force = Boolean(options?.force);
  const skipNotifications = Boolean(options?.skipNotifications);
  const modalityScope = options?.modality ?? "BOTH";
  const textLimit = options?.textLimit ?? DEFAULT_RETRIEVAL_CONFIG.textCandidateLimit;
  const imageLimit = options?.imageLimit ?? DEFAULT_RETRIEVAL_CONFIG.imageCandidateLimit;
  const mergedLimit = options?.mergedLimit ?? DEFAULT_RETRIEVAL_CONFIG.mergedCandidateLimit;

  const reportRes = await pool.query<ReportForMatchingRow>(
    `SELECT id, user_id, report_type, title, description, category,
            item_brand, item_color, location_description, incident_date, status,
            (approximate_location IS NOT NULL) AS has_geo
     FROM item_reports
     WHERE id = $1 AND deleted_at IS NULL`,
    [reportId],
  );
  const report = reportRes.rows[0];
  if (!report || report.status !== "OPEN") {
    await resolveMatchesForReport(reportId);
    return { processed: false, matchesUpserted: 0 };
  }

  const imagesRes = await pool.query<PrimaryImageRow>(
    `SELECT id, storage_key, mime_type
     FROM report_images
     WHERE report_id = $1
     ORDER BY display_order ASC, created_at ASC`,
    [reportId],
  );
  const imageKeys = imagesRes.rows.map((r) => r.storage_key);
  const contentHash = computeContentHash(report, imageKeys);
  const textContentHash = computeContentHash(report, []);
  const imageHash =
    imageKeys.length > 0
      ? crypto.createHash("sha256").update(imageKeys.join("|")).digest("hex")
      : null;

  const activeVersionsRes = await pool.query<EmbeddingVersionRow>(
    `SELECT id, modality, provider, model, model_version, dimensions, content_hash,
            vector_data::text AS vector_text
     FROM report_embedding_versions
     WHERE report_id = $1 AND is_active = TRUE AND status = 'READY'`,
    [reportId],
  );
  const activeText = activeVersionsRes.rows.find((r) => r.modality === "TEXT") ?? null;
  const activeImage = activeVersionsRes.rows.find((r) => r.modality === "IMAGE") ?? null;

  let textProvider: string | null = activeText?.provider ?? null;
  let textModel: string | null = activeText?.model ?? null;
  let textModelVersion: string | null = activeText?.model_version ?? null;
  let textDimensions: number | null = activeText?.dimensions ?? null;
  let textVectorText: string | null = activeText?.vector_text ?? null;

  let imageProvider: string | null = activeImage?.provider ?? null;
  let imageModel: string | null = activeImage?.model ?? null;
  let imageModelVersion: string | null = activeImage?.model_version ?? null;
  let imageDimensions: number | null = activeImage?.dimensions ?? null;
  let imageVectorText: string | null = activeImage?.vector_text ?? null;
  let storedImageHash: string | null = activeImage?.content_hash ?? null;

  const aiClient = getAiClient();
  let embeddingsUpdated = false;

  const shouldGenerateText =
    (modalityScope === "TEXT" || modalityScope === "BOTH") &&
    (!activeText || activeText.content_hash !== textContentHash || force);

  if (shouldGenerateText) {
    const textResult = await aiClient.embedText({
      title: report.title,
      description: report.description,
      category: report.category,
      itemBrand: report.item_brand,
      itemColor: report.item_color,
    });
    const nextTextLiteral = toVectorLiteral(textResult.vector);
    const nextTextVersion = textResult.modelVersion ?? "v1";
    await stageAndActivateEmbedding({
      reportId,
      modality: "TEXT",
      provider: textResult.provider,
      model: textResult.model,
      modelVersion: nextTextVersion,
      dimensions: textResult.dimensions,
      contentHash: textContentHash,
      vector: textResult.vector,
      vectorLiteral: nextTextLiteral,
    });
    textProvider = textResult.provider;
    textModel = textResult.model;
    textModelVersion = nextTextVersion;
    textDimensions = textResult.dimensions;
    textVectorText = nextTextLiteral;
    embeddingsUpdated = true;
  }

  if (imagesRes.rows.length === 0) {
    if (activeImage) {
      await deactivateActiveEmbedding(reportId, "IMAGE");
      embeddingsUpdated = true;
    }
    imageProvider = null;
    imageModel = null;
    imageModelVersion = null;
    imageDimensions = null;
    imageVectorText = null;
    storedImageHash = null;
  } else if (
    (modalityScope === "IMAGE" || modalityScope === "BOTH") &&
    (!activeImage || activeImage.content_hash !== imageHash || force)
  ) {
    try {
      const imageVectors: number[][] = [];
      let lastImgProvider: string | null = null;
      let lastImgModel: string | null = null;
      let lastImgVersion: string | null = null;

      for (const imgRow of imagesRes.rows) {
        const buffer = await getStorageProvider().readImage(imgRow.storage_key);
        const imgResult = await aiClient.embedImage(buffer, imgRow.mime_type);
        if (
          imageVectors.length === 0 ||
          imgResult.vector.length === imageVectors[0]!.length
        ) {
          imageVectors.push(imgResult.vector);
          lastImgProvider = imgResult.provider;
          lastImgModel = imgResult.model;
          lastImgVersion = imgResult.modelVersion ?? "v1";
        }
      }

      if (imageVectors.length > 0 && lastImgProvider && lastImgModel && imageHash) {
        const dims = imageVectors[0]!.length;
        const pooled = new Array<number>(dims).fill(0);
        for (const vec of imageVectors) {
          for (let i = 0; i < dims; i++) {
            pooled[i]! += vec[i]!;
          }
        }
        const norm = Math.sqrt(pooled.reduce((acc, v) => acc + v * v, 0));
        const normalized = norm > 1e-12 ? pooled.map((v) => v / norm) : pooled;
        const nextImgLiteral = toVectorLiteral(normalized);
        const nextImgVersion = lastImgVersion ?? "v1";

        await stageAndActivateEmbedding({
          reportId,
          modality: "IMAGE",
          provider: lastImgProvider,
          model: lastImgModel,
          modelVersion: nextImgVersion,
          dimensions: dims,
          contentHash: imageHash,
          vector: normalized,
          vectorLiteral: nextImgLiteral,
        });

        imageProvider = lastImgProvider;
        imageModel = lastImgModel;
        imageModelVersion = nextImgVersion;
        imageDimensions = dims;
        imageVectorText = nextImgLiteral;
        storedImageHash = imageHash;
        embeddingsUpdated = true;
      }
    } catch (err) {
      if (modalityScope === "IMAGE") {
        throw err;
      }
      logger.warn(
        { err, reportId },
        "Image embedding failed; preserving previous active image embedding if present",
      );
    }
  }

  if (embeddingsUpdated && textVectorText && textProvider && textModel && textModelVersion && textDimensions) {
    await pool.query(
      `INSERT INTO report_embeddings (
         report_id, content_hash, text_provider, text_model, text_model_version, text_dimensions, text_embedding,
         image_provider, image_model, image_model_version, image_dimensions, image_embedding, image_content_hash,
         embedding_status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::vector, $8, $9, $10, $11, $12::vector, $13, 'READY')
       ON CONFLICT (report_id) DO UPDATE SET
         content_hash = EXCLUDED.content_hash,
         text_provider = EXCLUDED.text_provider,
         text_model = EXCLUDED.text_model,
         text_model_version = EXCLUDED.text_model_version,
         text_dimensions = EXCLUDED.text_dimensions,
         text_embedding = EXCLUDED.text_embedding,
         image_provider = EXCLUDED.image_provider,
         image_model = EXCLUDED.image_model,
         image_model_version = EXCLUDED.image_model_version,
         image_dimensions = EXCLUDED.image_dimensions,
         image_embedding = EXCLUDED.image_embedding,
         image_content_hash = EXCLUDED.image_content_hash,
         embedding_status = 'READY'`,
      [
        reportId,
        contentHash,
        textProvider,
        textModel,
        textModelVersion,
        textDimensions,
        textVectorText,
        imageProvider,
        imageModel,
        imageModelVersion,
        imageDimensions,
        imageVectorText,
        storedImageHash,
      ],
    );
  }

  const { mergedCandidates } = await retrieveMultimodalCandidates({
    reportId,
    reportType: report.report_type,
    category: report.category,
    textVectorText,
    textDimensions,
    textModel,
    textModelVersion,
    imageVectorText,
    imageDimensions,
    imageModel,
    imageModelVersion,
    textLimit,
    imageLimit,
    mergedLimit,
  });

  const scored = mergedCandidates
    .map((candidate) => {
      const lostPart =
        report.report_type === "LOST"
          ? {
              category: report.category,
              itemBrand: report.item_brand,
              itemColor: report.item_color,
              incidentDate: formatDate(report.incident_date),
              locationDescription: report.location_description,
            }
          : {
              category: candidate.category,
              itemBrand: candidate.item_brand,
              itemColor: candidate.item_color,
              incidentDate: formatDate(candidate.incident_date),
              locationDescription: candidate.location_description,
            };

      const foundPart =
        report.report_type === "FOUND"
          ? {
              category: report.category,
              itemBrand: report.item_brand,
              itemColor: report.item_color,
              incidentDate: formatDate(report.incident_date),
              locationDescription: report.location_description,
            }
          : {
              category: candidate.category,
              itemBrand: candidate.item_brand,
              itemColor: candidate.item_color,
              incidentDate: formatDate(candidate.incident_date),
              locationDescription: candidate.location_description,
            };

      const evaluation = scoreMatchCandidate({
        lost: lostPart,
        found: foundPart,
        textSimilarity: candidate.text_similarity !== null ? Number(candidate.text_similarity) : null,
        imageSimilarity: candidate.image_similarity !== null ? Number(candidate.image_similarity) : null,
        distanceMeters: candidate.distance_meters !== null ? Number(candidate.distance_meters) : null,
      });

      return {
        lostReportId: report.report_type === "LOST" ? report.id : candidate.id,
        foundReportId: report.report_type === "FOUND" ? report.id : candidate.id,
        lostContentHash: report.report_type === "LOST" ? contentHash : candidate.content_hash,
        foundContentHash: report.report_type === "FOUND" ? contentHash : candidate.content_hash,
        ...evaluation,
      };
    })
    .filter((item) => item.relevanceScore >= env.MATCH_MIN_SCORE)
    .sort((a, b) => b.relevanceScore - a.relevanceScore)
    .slice(0, env.MATCH_MAX_SUGGESTIONS);

  let upserted = 0;
  let notifiedMatches = 0;
  const pendingOutboxIds: Array<string | null> = [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (const item of scored) {
      const existingMatch = await client.query<{
        id: string;
        status: MatchStatus;
        lost_content_hash: string;
        found_content_hash: string;
      }>(
        `SELECT id, status, lost_content_hash, found_content_hash
         FROM report_matches
         WHERE lost_report_id = $1 AND found_report_id = $2
         FOR UPDATE`,
        [item.lostReportId, item.foundReportId],
      );

      const current = existingMatch.rows[0];
      if (current) {
        const contentUnchanged =
          current.lost_content_hash === item.lostContentHash &&
          current.found_content_hash === item.foundContentHash;

        if (current.status === "CLAIM_SUBMITTED" || current.status === "RESOLVED") {
          continue;
        }
        if (current.status === "DISMISSED" && contentUnchanged && !force) {
          continue;
        }

        const nextStatus: MatchStatus =
          current.status === "DISMISSED" && (force || !contentUnchanged)
            ? "SUGGESTED"
            : current.status;

        await client.query(
          `UPDATE report_matches
           SET text_score = $1, image_score = $2, category_score = $3,
               attribute_score = $4, geo_score = $5, temporal_score = $6,
               relevance_score = $7, algorithm_version = $8,
               explanations = $9::jsonb, missing_signals = $10::jsonb,
               status = $11, lost_content_hash = $12, found_content_hash = $13
           WHERE id = $14`,
          [
            item.scores.textScore,
            item.scores.imageScore,
            item.scores.categoryScore,
            item.scores.attributeScore,
            item.scores.geoScore,
            item.scores.temporalScore,
            item.relevanceScore,
            ALGORITHM_VERSION,
            JSON.stringify(item.explanations),
            JSON.stringify(item.missingSignals),
            nextStatus,
            item.lostContentHash,
            item.foundContentHash,
            current.id,
          ],
        );
        upserted += 1;
      } else {
        const insertMatchRes = await client.query<{ id: string }>(
          `INSERT INTO report_matches (
             lost_report_id, found_report_id,
             text_score, image_score, category_score, attribute_score,
             geo_score, temporal_score, relevance_score, algorithm_version,
             explanations, missing_signals, status,
             lost_content_hash, found_content_hash
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, 'SUGGESTED', $13, $14)
           ON CONFLICT (lost_report_id, found_report_id) DO NOTHING
           RETURNING id`,
          [
            item.lostReportId,
            item.foundReportId,
            item.scores.textScore,
            item.scores.imageScore,
            item.scores.categoryScore,
            item.scores.attributeScore,
            item.scores.geoScore,
            item.scores.temporalScore,
            item.relevanceScore,
            ALGORITHM_VERSION,
            JSON.stringify(item.explanations),
            JSON.stringify(item.missingSignals),
            item.lostContentHash,
            item.foundContentHash,
          ],
        );
        const newMatchId = insertMatchRes.rows[0]?.id;
        upserted += 1;

        if (
          newMatchId &&
          !skipNotifications &&
          item.relevanceScore >= env.MATCH_NOTIFY_MIN_SCORE &&
          notifiedMatches < 5
        ) {
          const ownersRes = await client.query<{
            id: string;
            user_id: string;
            title: string;
            report_type: ReportType;
          }>(
            `SELECT id, user_id, title, report_type
             FROM item_reports
             WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
            [[item.lostReportId, item.foundReportId]],
          );
          const lostOwnerRow = ownersRes.rows.find((r) => r.id === item.lostReportId);
          const foundOwnerRow = ownersRes.rows.find((r) => r.id === item.foundReportId);

          if (
            lostOwnerRow &&
            foundOwnerRow &&
            lostOwnerRow.user_id !== foundOwnerRow.user_id
          ) {
            const pct = Math.round(item.relevanceScore * 100);
            const lostOutbox = await recordNotificationEvent(client, {
              recipientUserId: lostOwnerRow.user_id,
              type: "NEW_POTENTIAL_MATCH",
              title: "New Potential AI Match",
              message: `A ${pct}% match was found between your lost report "${lostOwnerRow.title}" and a found item "${foundOwnerRow.title}".`,
              dedupeKey: `match:${newMatchId}`,
              relatedReportId: lostOwnerRow.id,
              relatedMatchId: newMatchId,
              emailSubject: `LostLoop: New ${pct}% match for "${lostOwnerRow.title}"`,
              actionPath: `/matches/${newMatchId}`,
              actionLabel: "Review Potential Match",
            });
            const foundOutbox = await recordNotificationEvent(client, {
              recipientUserId: foundOwnerRow.user_id,
              type: "NEW_POTENTIAL_MATCH",
              title: "New Potential AI Match",
              message: `A ${pct}% match was found between your found report "${foundOwnerRow.title}" and a lost item "${lostOwnerRow.title}".`,
              dedupeKey: `match:${newMatchId}`,
              relatedReportId: foundOwnerRow.id,
              relatedMatchId: newMatchId,
              emailSubject: `LostLoop: New ${pct}% match for "${foundOwnerRow.title}"`,
              actionPath: `/matches/${newMatchId}`,
              actionLabel: "Review Potential Match",
            });
            pendingOutboxIds.push(lostOutbox.outboxId, foundOutbox.outboxId);
            notifiedMatches += 1;
          }
        }
      }
    }

    await client.query("COMMIT");
    await enqueueNotificationOutboxBatch(pendingOutboxIds);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return { processed: true, matchesUpserted: upserted };
}

export async function resolveMatchesForReport(reportId: string): Promise<void> {
  await getPool().query(
    `UPDATE report_matches
     SET status = 'RESOLVED'
     WHERE (lost_report_id = $1 OR found_report_id = $1)
       AND status IN ('SUGGESTED', 'VIEWED')`,
    [reportId],
  );
}

export async function markMatchClaimSubmitted(
  foundReportId: string,
  lostReportId?: string | null,
): Promise<void> {
  if (!lostReportId) return;
  await getPool().query(
    `UPDATE report_matches
     SET status = 'CLAIM_SUBMITTED'
     WHERE found_report_id = $1 AND lost_report_id = $2
       AND status IN ('SUGGESTED', 'VIEWED')`,
    [foundReportId, lostReportId],
  );
}

export async function listUserMatches(
  userId: string,
  filters: {
    status?: MatchStatus;
    sort: "relevance" | "newest";
    page: number;
    limit: number;
  },
): Promise<PaginatedMatches> {
  const pool = getPool();
  const conditions: string[] = [
    "(lr.user_id = $1 OR fr.user_id = $1)",
    "lr.status = 'OPEN'",
    "fr.status = 'OPEN'",
  ];
  const params: unknown[] = [userId];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`m.status = $${params.length}`);
  }

  const whereClause = conditions.join(" AND ");
  const orderBy =
    filters.sort === "newest" ? "m.created_at DESC" : "m.relevance_score DESC, m.created_at DESC";
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM report_matches m
     INNER JOIN item_reports lr ON lr.id = m.lost_report_id AND lr.deleted_at IS NULL
     INNER JOIN item_reports fr ON fr.id = m.found_report_id AND fr.deleted_at IS NULL
     WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<MatchJoinedRow>(
    `${MATCH_SELECT_SQL}
     WHERE ${whereClause}
     ORDER BY ${orderBy}
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const reportIds = Array.from(
    new Set(rowsRes.rows.flatMap((r) => [r.lost_report_id, r.found_report_id])),
  );
  const imagesMap = await fetchImagesMap(reportIds);

  return {
    items: rowsRes.rows.map((row) => mapMatchRow(row, { userId, role: "USER" }, imagesMap)),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1),
    },
  };
}

export async function getMatchById(
  matchId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
): Promise<MatchItem> {
  const res = await getPool().query<MatchJoinedRow>(
    `${MATCH_SELECT_SQL} WHERE m.id = $1`,
    [matchId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("Match not found", { statusCode: 404, code: "MATCH_NOT_FOUND" });
  }

  const isParticipant = row.lost_user_id === actor.userId || row.found_user_id === actor.userId;
  const isStaff = canActAsStaffOnTarget(actor, row.lost_user_id, row.found_user_id);
  if (!isParticipant && !isStaff) {
    throw new AppError("You do not have permission to view this match", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  const imagesMap = await fetchImagesMap([row.lost_report_id, row.found_report_id]);
  return mapMatchRow(row, actor, imagesMap);
}

export async function updateMatchStatus(
  matchId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
  targetStatus: "VIEWED" | "DISMISSED",
): Promise<MatchItem> {
  const pool = getPool();
  const existing = await pool.query<{
    id: string;
    status: MatchStatus;
    lost_user_id: string;
    found_user_id: string;
  }>(
    `SELECT m.id, m.status, lr.user_id AS lost_user_id, fr.user_id AS found_user_id
     FROM report_matches m
     INNER JOIN item_reports lr ON lr.id = m.lost_report_id AND lr.deleted_at IS NULL
     INNER JOIN item_reports fr ON fr.id = m.found_report_id AND fr.deleted_at IS NULL
     WHERE m.id = $1`,
    [matchId],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new AppError("Match not found", { statusCode: 404, code: "MATCH_NOT_FOUND" });
  }

  const isParticipant = row.lost_user_id === actor.userId || row.found_user_id === actor.userId;
  const isStaff = canActAsStaffOnTarget(actor, row.lost_user_id, row.found_user_id);
  if (!isParticipant && !isStaff) {
    throw new AppError("You do not have permission to update this match", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  if (row.status === "CLAIM_SUBMITTED" || row.status === "RESOLVED") {
    return getMatchById(matchId, actor);
  }
  if (targetStatus === "VIEWED" && row.status !== "SUGGESTED") {
    return getMatchById(matchId, actor);
  }

  await pool.query("UPDATE report_matches SET status = $1 WHERE id = $2", [targetStatus, matchId]);
  return getMatchById(matchId, actor);
}

export async function listMatchesForReport(
  reportId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
  includeDismissed = false,
): Promise<MatchItem[]> {
  const pool = getPool();
  const reportRes = await pool.query<{ id: string; user_id: string }>(
    "SELECT id, user_id FROM item_reports WHERE id = $1 AND deleted_at IS NULL",
    [reportId],
  );
  const report = reportRes.rows[0];
  if (!report) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }

  const isStaff = canActAsStaffOnTarget(actor, report.user_id);
  if (report.user_id !== actor.userId && !isStaff) {
    throw new AppError("Only the report owner can view AI matches for this report", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  const statusFilter = includeDismissed
    ? "m.status <> 'RESOLVED'"
    : "m.status IN ('SUGGESTED', 'VIEWED', 'CLAIM_SUBMITTED')";

  const rowsRes = await pool.query<MatchJoinedRow>(
    `${MATCH_SELECT_SQL}
     WHERE (m.lost_report_id = $1 OR m.found_report_id = $1)
       AND lr.status = 'OPEN'
       AND fr.status = 'OPEN'
       AND ${statusFilter}
     ORDER BY m.relevance_score DESC, m.created_at DESC`,
    [reportId],
  );

  const reportIds = Array.from(
    new Set(rowsRes.rows.flatMap((r) => [r.lost_report_id, r.found_report_id])),
  );
  const imagesMap = await fetchImagesMap(reportIds);

  return rowsRes.rows.map((row) => mapMatchRow(row, actor, imagesMap));
}

export async function reembedOutdatedReports(options?: {
  batchSize?: number;
  modality?: "TEXT" | "IMAGE" | "BOTH";
}): Promise<{ scanned: number; reembedded: number; failed: number }> {
  const pool = getPool();
  const batchSize = Math.max(1, Math.min(100, options?.batchSize ?? 25));
  const modality = options?.modality ?? "BOTH";

  const staleIds = new Set<string>();

  if (modality === "TEXT" || modality === "BOTH") {
    const sampleText = await getAiClient().embedText({
      title: "probe",
      description: "probe",
      category: "OTHER",
      itemBrand: null,
      itemColor: null,
    });
    const activeTextModel = sampleText.model;
    const activeTextVersion = sampleText.modelVersion ?? "v1";

    const staleTextRes = await pool.query<{ id: string }>(
      `SELECT r.id
       FROM item_reports r
       LEFT JOIN report_embedding_versions v
         ON v.report_id = r.id
        AND v.modality = 'TEXT'
        AND v.is_active = TRUE
        AND v.status = 'READY'
       WHERE r.deleted_at IS NULL
         AND r.status = 'OPEN'
         AND (
           v.id IS NULL
           OR v.model <> $1
           OR v.model_version <> $2
         )
       ORDER BY r.created_at DESC
       LIMIT $3`,
      [activeTextModel, activeTextVersion, batchSize],
    );
    for (const r of staleTextRes.rows) {
      staleIds.add(r.id);
    }
  }

  if (modality === "IMAGE" || modality === "BOTH") {
    // 1x1 valid PNG probe to discover the active image model & version
    const probePng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const sampleImage = await getAiClient().embedImage(probePng, "image/png");
    const activeImageModel = sampleImage.model;
    const activeImageVersion = sampleImage.modelVersion ?? "v1";

    const staleImageRes = await pool.query<{ id: string }>(
      `SELECT r.id
       FROM item_reports r
       INNER JOIN LATERAL (
         SELECT 1 FROM report_images ri WHERE ri.report_id = r.id LIMIT 1
       ) has_img ON TRUE
       LEFT JOIN report_embedding_versions v
         ON v.report_id = r.id
        AND v.modality = 'IMAGE'
        AND v.is_active = TRUE
        AND v.status = 'READY'
       WHERE r.deleted_at IS NULL
         AND r.status = 'OPEN'
         AND (
           v.id IS NULL
           OR v.model <> $1
           OR v.model_version <> $2
         )
       ORDER BY r.created_at DESC
       LIMIT $3`,
      [activeImageModel, activeImageVersion, batchSize],
    );
    for (const r of staleImageRes.rows) {
      staleIds.add(r.id);
    }
  }

  const targetIds = Array.from(staleIds).slice(0, batchSize);
  let reembedded = 0;
  let failed = 0;
  for (const id of targetIds) {
    try {
      await processReportMatching(id, {
        force: true,
        skipNotifications: true,
        modality,
      });
      reembedded += 1;
    } catch (err) {
      failed += 1;
      logger.warn({ err, reportId: id, modality }, "Resumable re-embedding failed for report");
    }
  }

  return {
    scanned: targetIds.length,
    reembedded,
    failed,
  };
}
