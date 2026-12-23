import type {
  OwnerItemReport,
  PaginatedReports,
  PublicItemReport,
  ReportCategory,
  ReportImageInfo,
  ReportStatus,
  ReportType,
  UserRole,
} from "@lostloop/shared";
import { getEnv } from "../config/env.js";
import { getPool } from "../db/pool.js";
import { AppError } from "../errors/app-error.js";
import { canActAsStaffOnTarget } from "../utils/demo-isolation.js";
import { detectValidatedImageType } from "../utils/image-validation.js";
import { resolveMatchesForReport } from "./matching/matching.service.js";
import { enqueueReportMatching } from "./matching/queue.js";
import { enqueueDetectionJob, recordDetectionJob } from "./admin/detection-queue.service.js";
import { getStorageProvider } from "./storage/index.js";

interface ReportRow {
  id: string;
  user_id: string;
  report_type: ReportType;
  title: string;
  description: string;
  category: ReportCategory;
  item_brand: string | null;
  item_color: string | null;
  item_identifiers: string | null;
  location_description: string;
  incident_date: Date | string;
  status: ReportStatus;
  moderation_status?: string;
  created_at: Date;
  updated_at: Date;
}

interface ReportImageRow {
  id: string;
  report_id: string;
  storage_key: string;
  mime_type: string;
  file_size: number;
  display_order: number;
  created_at: Date;
}

function formatIncidentDate(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

function mapImageRow(row: ReportImageRow): ReportImageInfo {
  return {
    id: row.id,
    reportId: row.report_id,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    displayOrder: row.display_order,
    url: `/api/v1/reports/${row.report_id}/images/${row.id}`,
    createdAt: row.created_at.toISOString(),
  };
}

function mapPublicReport(
  row: ReportRow,
  images: ReportImageInfo[],
  isOwner?: boolean,
): PublicItemReport {
  return {
    id: row.id,
    reportType: row.report_type,
    title: row.title,
    description: row.description,
    category: row.category,
    itemBrand: row.item_brand,
    itemColor: row.item_color,
    locationDescription: row.location_description,
    incidentDate: formatIncidentDate(row.incident_date),
    status: row.status,
    images,
    ...(isOwner !== undefined ? { isOwner } : {}),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapOwnerReport(row: ReportRow, images: ReportImageInfo[]): OwnerItemReport {
  return {
    ...mapPublicReport(row, images, true),
    itemIdentifiers: row.item_identifiers,
    isOwner: true,
  };
}

async function fetchImagesByReportIds(reportIds: string[]): Promise<Map<string, ReportImageInfo[]>> {
  const map = new Map<string, ReportImageInfo[]>();
  if (reportIds.length === 0) {
    return map;
  }

  const pool = getPool();
  const res = await pool.query<ReportImageRow>(
    `SELECT id, report_id, storage_key, mime_type, file_size, display_order, created_at
     FROM report_images
     WHERE report_id = ANY($1::uuid[])
     ORDER BY display_order ASC, created_at ASC`,
    [reportIds],
  );

  for (const row of res.rows) {
    const existing = map.get(row.report_id) ?? [];
    existing.push(mapImageRow(row));
    map.set(row.report_id, existing);
  }
  return map;
}

function assertReportAccess(
  reportUserId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
): void {
  const isOwner = reportUserId === actor.userId;
  const isPrivileged = canActAsStaffOnTarget(actor, reportUserId);
  if (!isOwner && !isPrivileged) {
    throw new AppError("You do not have permission to modify this report", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }
}

export async function createReport(
  userId: string,
  input: {
    reportType: ReportType;
    title: string;
    description: string;
    category: ReportCategory;
    itemBrand?: string | null;
    itemColor?: string | null;
    itemIdentifiers?: string | null;
    locationDescription: string;
    approximateLat?: number | null;
    approximateLng?: number | null;
    incidentDate: string;
  },
): Promise<OwnerItemReport> {
  const pool = getPool();
  const hasCoords =
    typeof input.approximateLat === "number" && typeof input.approximateLng === "number";

  const client = await pool.connect();
  let row: ReportRow | undefined;
  let detectionJobId: string | null = null;
  try {
    await client.query("BEGIN");
    const res = await client.query<ReportRow>(
      `INSERT INTO item_reports (
         user_id, report_type, title, description, category,
         item_brand, item_color, item_identifiers, location_description,
         approximate_location, incident_date
       )
       VALUES (
         $1, $2, $3, $4, $5,
         $6, $7, $8, $9,
         ${hasCoords ? "ST_SetSRID(ST_MakePoint($11, $10), 4326)::geography" : "NULL"},
         $${hasCoords ? "12" : "10"}
       )
       RETURNING id, user_id, report_type, title, description, category,
                 item_brand, item_color, item_identifiers, location_description,
                 incident_date, status, created_at, updated_at`,
      hasCoords
        ? [
            userId,
            input.reportType,
            input.title.trim(),
            input.description.trim(),
            input.category,
            input.itemBrand ? input.itemBrand.trim() : null,
            input.itemColor ? input.itemColor.trim() : null,
            input.itemIdentifiers ? input.itemIdentifiers.trim() : null,
            input.locationDescription.trim(),
            input.approximateLat,
            input.approximateLng,
            input.incidentDate,
          ]
        : [
            userId,
            input.reportType,
            input.title.trim(),
            input.description.trim(),
            input.category,
            input.itemBrand ? input.itemBrand.trim() : null,
            input.itemColor ? input.itemColor.trim() : null,
            input.itemIdentifiers ? input.itemIdentifiers.trim() : null,
            input.locationDescription.trim(),
            input.incidentDate,
          ],
    );

    row = res.rows[0];
    if (!row) {
      throw new Error("Failed to create report");
    }

    detectionJobId = await recordDetectionJob(client, {
      eventType: "REPORT_CREATED",
      ruleCodes: [
        "DUPLICATE_REPORT_FLOOD",
        "BURST_REPORT_CREATION",
        "MANIPULATED_OR_MISLEADING_REPORT",
      ],
      targetUserId: userId,
      targetReportId: row.id,
      dedupeKey: `report_created:${row.id}`,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  void enqueueDetectionJob(detectionJobId);
  void enqueueReportMatching(row.id);
  return mapOwnerReport(row, []);
}

export async function listPublicReports(filters: {
  q?: string;
  reportType?: ReportType;
  category?: ReportCategory;
  status?: ReportStatus;
  dateFrom?: string;
  dateTo?: string;
  sort: "newest" | "oldest";
  page: number;
  limit: number;
}): Promise<PaginatedReports> {
  const pool = getPool();
  const conditions: string[] = [
    "deleted_at IS NULL",
    "moderation_status IN ('APPROVED', 'PENDING_REVIEW')",
  ];
  const params: unknown[] = [];

  if (filters.q) {
    params.push(`%${filters.q}%`);
    conditions.push(`(title ILIKE $${params.length} OR description ILIKE $${params.length})`);
  }
  if (filters.reportType) {
    params.push(filters.reportType);
    conditions.push(`report_type = $${params.length}`);
  }
  if (filters.category) {
    params.push(filters.category);
    conditions.push(`category = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    conditions.push(`incident_date >= $${params.length}`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    conditions.push(`incident_date <= $${params.length}`);
  }

  const whereClause = conditions.join(" AND ");
  const orderDirection = filters.sort === "oldest" ? "ASC" : "DESC";
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM item_reports WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<ReportRow>(
    `SELECT id, user_id, report_type, title, description, category,
            item_brand, item_color, NULL::text AS item_identifiers,
            location_description, incident_date, status, created_at, updated_at
     FROM item_reports
     WHERE ${whereClause}
     ORDER BY created_at ${orderDirection}
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const imagesMap = await fetchImagesByReportIds(rowsRes.rows.map((r) => r.id));

  return {
    items: rowsRes.rows.map((row) => mapPublicReport(row, imagesMap.get(row.id) ?? [])),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1),
    },
  };
}

export async function listUserReports(
  userId: string,
  status?: ReportStatus,
): Promise<OwnerItemReport[]> {
  const pool = getPool();
  const params: unknown[] = [userId];
  let statusFilter = "";
  if (status) {
    params.push(status);
    statusFilter = `AND status = $${params.length}`;
  }

  const res = await pool.query<ReportRow>(
    `SELECT id, user_id, report_type, title, description, category,
            item_brand, item_color, item_identifiers, location_description,
            incident_date, status, created_at, updated_at
     FROM item_reports
     WHERE user_id = $1 AND deleted_at IS NULL ${statusFilter}
     ORDER BY created_at DESC`,
    params,
  );

  const imagesMap = await fetchImagesByReportIds(res.rows.map((r) => r.id));
  return res.rows.map((row) => mapOwnerReport(row, imagesMap.get(row.id) ?? []));
}

export async function getReportById(
  reportId: string,
  actor?: { userId: string; role: UserRole; isDemoStaff?: boolean },
): Promise<PublicItemReport | OwnerItemReport> {
  const pool = getPool();
  const res = await pool.query<ReportRow>(
    `SELECT id, user_id, report_type, title, description, category,
            item_brand, item_color, item_identifiers, location_description,
            incident_date, status, moderation_status, created_at, updated_at
     FROM item_reports
     WHERE id = $1 AND deleted_at IS NULL`,
    [reportId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError("Report not found", {
      statusCode: 404,
      code: "REPORT_NOT_FOUND",
    });
  }

  const canViewPrivate =
    Boolean(actor) &&
    (row.user_id === actor?.userId || canActAsStaffOnTarget(actor, row.user_id));

  if (
    !canViewPrivate &&
    row.moderation_status &&
    row.moderation_status !== "APPROVED" &&
    row.moderation_status !== "PENDING_REVIEW"
  ) {
    throw new AppError("Report not found", {
      statusCode: 404,
      code: "REPORT_NOT_FOUND",
    });
  }

  const imagesMap = await fetchImagesByReportIds([row.id]);
  const images = imagesMap.get(row.id) ?? [];

  if (canViewPrivate) {
    return mapOwnerReport(row, images);
  }
  return mapPublicReport(row, images, false);
}

export async function updateReport(
  reportId: string,
  actor: { userId: string; role: UserRole },
  input: {
    reportType?: ReportType;
    title?: string;
    description?: string;
    category?: ReportCategory;
    itemBrand?: string | null;
    itemColor?: string | null;
    itemIdentifiers?: string | null;
    locationDescription?: string;
    approximateLat?: number | null;
    approximateLng?: number | null;
    incidentDate?: string;
  },
): Promise<OwnerItemReport> {
  const pool = getPool();
  const existingRes = await pool.query<{ id: string; user_id: string; status: ReportStatus }>(
    "SELECT id, user_id, status FROM item_reports WHERE id = $1 AND deleted_at IS NULL",
    [reportId],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  assertReportAccess(existing.user_id, actor);
  if (existing.status === "PENDING_RETURN") {
    throw new AppError(
      "Cannot manually change report status while a handover is in progress",
      { statusCode: 400, code: "HANDOVER_IN_PROGRESS" },
    );
  }

  const sets: string[] = [];
  const params: unknown[] = [];

  const addField = (col: string, val: unknown) => {
    params.push(val);
    sets.push(`${col} = $${params.length}`);
  };

  if (input.reportType !== undefined) addField("report_type", input.reportType);
  if (input.title !== undefined) addField("title", input.title.trim());
  if (input.description !== undefined) addField("description", input.description.trim());
  if (input.category !== undefined) addField("category", input.category);
  if (input.itemBrand !== undefined) {
    addField("item_brand", input.itemBrand ? input.itemBrand.trim() : null);
  }
  if (input.itemColor !== undefined) {
    addField("item_color", input.itemColor ? input.itemColor.trim() : null);
  }
  if (input.itemIdentifiers !== undefined) {
    addField("item_identifiers", input.itemIdentifiers ? input.itemIdentifiers.trim() : null);
  }
  if (input.locationDescription !== undefined) {
    addField("location_description", input.locationDescription.trim());
  }
  if (input.incidentDate !== undefined) addField("incident_date", input.incidentDate);

  if (input.approximateLat !== undefined && input.approximateLng !== undefined) {
    if (input.approximateLat === null || input.approximateLng === null) {
      sets.push("approximate_location = NULL");
    } else {
      params.push(input.approximateLng, input.approximateLat);
      sets.push(
        `approximate_location = ST_SetSRID(ST_MakePoint($${params.length - 1}, $${params.length}), 4326)::geography`,
      );
    }
  }

  params.push(reportId);
  const client = await pool.connect();
  let row: ReportRow;
  let detectionJobId: string | null = null;
  try {
    await client.query("BEGIN");
    const updatedRes = await client.query<ReportRow>(
      `UPDATE item_reports
       SET ${sets.join(", ")}
       WHERE id = $${params.length} AND deleted_at IS NULL
       RETURNING id, user_id, report_type, title, description, category,
                 item_brand, item_color, item_identifiers, location_description,
                 incident_date, status, created_at, updated_at`,
      params,
    );

    row = updatedRes.rows[0]!;
    detectionJobId = await recordDetectionJob(client, {
      eventType: "REPORT_UPDATED",
      ruleCodes: ["DUPLICATE_REPORT_FLOOD", "MANIPULATED_OR_MISLEADING_REPORT"],
      targetUserId: row.user_id,
      targetReportId: row.id,
      dedupeKey: `report_updated:${row.id}`,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  void enqueueDetectionJob(detectionJobId);
  void enqueueReportMatching(row.id);
  const imagesMap = await fetchImagesByReportIds([row.id]);
  return mapOwnerReport(row, imagesMap.get(row.id) ?? []);
}

export async function updateReportStatus(
  reportId: string,
  actor: { userId: string; role: UserRole },
  status: ReportStatus,
): Promise<OwnerItemReport> {
  const pool = getPool();
  const existingRes = await pool.query<{ id: string; user_id: string; status: ReportStatus }>(
    "SELECT id, user_id, status FROM item_reports WHERE id = $1 AND deleted_at IS NULL",
    [reportId],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  assertReportAccess(existing.user_id, actor);
  if (existing.status === "PENDING_RETURN") {
    throw new AppError(
      "Cannot manually change report status while a handover is in progress",
      { statusCode: 400, code: "HANDOVER_IN_PROGRESS" },
    );
  }

  const res = await pool.query<ReportRow>(
    `UPDATE item_reports
     SET status = $1
     WHERE id = $2 AND deleted_at IS NULL
     RETURNING id, user_id, report_type, title, description, category,
               item_brand, item_color, item_identifiers, location_description,
               incident_date, status, created_at, updated_at`,
    [status, reportId],
  );

  const row = res.rows[0]!;
  if (status === "CLOSED") {
    await resolveMatchesForReport(row.id);
  } else {
    void enqueueReportMatching(row.id);
  }
  const imagesMap = await fetchImagesByReportIds([row.id]);
  return mapOwnerReport(row, imagesMap.get(row.id) ?? []);
}

export async function deleteReport(
  reportId: string,
  actor: { userId: string; role: UserRole },
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  let storageKeysToDelete: string[] = [];

  try {
    await client.query("BEGIN");

    const existingRes = await client.query<{ id: string; user_id: string }>(
      "SELECT id, user_id FROM item_reports WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
      [reportId],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
    }
    assertReportAccess(existing.user_id, actor);

    const imagesRes = await client.query<{ storage_key: string }>(
      "DELETE FROM report_images WHERE report_id = $1 RETURNING storage_key",
      [reportId],
    );
    storageKeysToDelete = imagesRes.rows.map((r) => r.storage_key);

    await client.query("UPDATE item_reports SET deleted_at = NOW() WHERE id = $1", [reportId]);

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const storage = getStorageProvider();
  await Promise.all(storageKeysToDelete.map((key) => storage.deleteImage(key)));
  await resolveMatchesForReport(reportId);
}

export async function addReportImages(
  reportId: string,
  actor: { userId: string; role: UserRole },
  files: Array<{ buffer: Buffer; size: number }>,
): Promise<ReportImageInfo[]> {
  if (files.length === 0) {
    throw new AppError("At least one image file is required", {
      statusCode: 400,
      code: "NO_IMAGES_PROVIDED",
    });
  }

  const env = getEnv();
  const pool = getPool();
  const storage = getStorageProvider();

  const existingRes = await pool.query<{ id: string; user_id: string }>(
    "SELECT id, user_id FROM item_reports WHERE id = $1 AND deleted_at IS NULL",
    [reportId],
  );
  const report = existingRes.rows[0];
  if (!report) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  assertReportAccess(report.user_id, actor);

  const countRes = await pool.query<{ count: string; max_order: string | null }>(
    "SELECT COUNT(*)::text AS count, MAX(display_order)::text AS max_order FROM report_images WHERE report_id = $1",
    [reportId],
  );
  const currentCount = Number(countRes.rows[0]?.count ?? 0);
  if (currentCount + files.length > env.MAX_IMAGES_PER_REPORT) {
    throw new AppError(
      `A report can have at most ${env.MAX_IMAGES_PER_REPORT} images`,
      { statusCode: 400, code: "MAX_IMAGES_EXCEEDED" },
    );
  }

  const validatedFiles = files.map((file) => {
    if (file.size <= 0 || file.size > env.MAX_IMAGE_SIZE_BYTES) {
      throw new AppError(
        `Image size must be between 1 byte and ${env.MAX_IMAGE_SIZE_BYTES} bytes`,
        { statusCode: 400, code: "INVALID_IMAGE_SIZE" },
      );
    }
    const detected = detectValidatedImageType(file.buffer);
    if (!detected) {
      throw new AppError(
        "Unsupported or invalid image file. Allowed formats: JPEG, PNG, WebP.",
        { statusCode: 400, code: "INVALID_IMAGE_FILE" },
      );
    }
    return { buffer: file.buffer, size: file.size, ...detected };
  });

  const savedKeys: string[] = [];
  const insertedImages: ReportImageInfo[] = [];
  let nextOrder = countRes.rows[0]?.max_order !== null ? Number(countRes.rows[0]?.max_order) + 1 : 0;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (const file of validatedFiles) {
      const storageKey = await storage.saveImage(file.buffer, file.extension);
      savedKeys.push(storageKey);

      const res = await client.query<ReportImageRow>(
        `INSERT INTO report_images (report_id, storage_key, mime_type, file_size, display_order)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, report_id, storage_key, mime_type, file_size, display_order, created_at`,
        [reportId, storageKey, file.mimeType, file.size, nextOrder++],
      );
      insertedImages.push(mapImageRow(res.rows[0]!));
    }

    await client.query("COMMIT");
    void enqueueReportMatching(reportId);
    return insertedImages;
  } catch (err) {
    await client.query("ROLLBACK");
    await Promise.all(savedKeys.map((key) => storage.deleteImage(key)));
    throw err;
  } finally {
    client.release();
  }
}

export async function removeReportImage(
  reportId: string,
  imageId: string,
  actor: { userId: string; role: UserRole },
): Promise<void> {
  const pool = getPool();
  const existingRes = await pool.query<{ id: string; user_id: string }>(
    "SELECT id, user_id FROM item_reports WHERE id = $1 AND deleted_at IS NULL",
    [reportId],
  );
  const report = existingRes.rows[0];
  if (!report) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  assertReportAccess(report.user_id, actor);

  const deletedRes = await pool.query<{ storage_key: string }>(
    "DELETE FROM report_images WHERE id = $1 AND report_id = $2 RETURNING storage_key",
    [imageId, reportId],
  );
  const deleted = deletedRes.rows[0];
  if (!deleted) {
    throw new AppError("Report image not found", { statusCode: 404, code: "IMAGE_NOT_FOUND" });
  }

  await getStorageProvider().deleteImage(deleted.storage_key);
  void enqueueReportMatching(reportId);
}

export async function getReportImageContent(
  reportId: string,
  imageId: string,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const pool = getPool();
  const res = await pool.query<{ storage_key: string; mime_type: string }>(
    `SELECT ri.storage_key, ri.mime_type
     FROM report_images ri
     INNER JOIN item_reports ir ON ir.id = ri.report_id
     WHERE ri.id = $1 AND ri.report_id = $2 AND ir.deleted_at IS NULL`,
    [imageId, reportId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError("Report image not found", { statusCode: 404, code: "IMAGE_NOT_FOUND" });
  }

  const buffer = await getStorageProvider().readImage(row.storage_key);
  return { buffer, mimeType: row.mime_type };
}
