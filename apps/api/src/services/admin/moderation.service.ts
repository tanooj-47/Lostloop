import type { PoolClient } from "pg";
import type {
  AdminModerationReportItem,
  AdminUserSummary,
  AlertSeverity,
  ModerationCaseItem,
  ModerationCaseSource,
  ModerationCaseStatus,
  ModerationStatus,
  ReportCategory,
  ReportImageInfo,
  ReportStatus,
  ReportType,
  UserRole,
} from "@lostloop/shared";
import { getPool } from "../../db/pool.js";
import { AppError } from "../../errors/app-error.js";
import { isAccountEligible, isCurrentlySuspended } from "../../utils/account-eligibility.js";
import {
  DEMO_USER_IDS,
  demoIsolationError,
  isDemoSeedUserId,
  PROTECTED_PRIMARY_DEMO_EMAILS,
} from "../../utils/demo-isolation.js";
import { resolveMatchesForReport } from "../matching/matching.service.js";
import { recordAdminAuditLog } from "./audit.service.js";
import { enqueueDetectionJob, recordDetectionJob } from "./detection-queue.service.js";

function formatDate(v: Date | string): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function fetchReportImagesMap(
  reportIds: string[],
): Promise<Map<string, ReportImageInfo[]>> {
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
  for (const r of res.rows) {
    const list = map.get(r.report_id) ?? [];
    list.push({
      id: r.id,
      reportId: r.report_id,
      mimeType: r.mime_type,
      fileSize: r.file_size,
      displayOrder: r.display_order,
      url: `/api/v1/reports/${r.report_id}/images/${r.id}`,
      createdAt: r.created_at.toISOString(),
    });
    map.set(r.report_id, list);
  }
  return map;
}

export async function flagReportForModeration(
  reportId: string,
  reporterUserId: string,
  reason: string,
): Promise<ModerationCaseItem> {
  const pool = getPool();
  const repRes = await pool.query<{ id: string; user_id: string; title: string }>(
    `SELECT id, user_id, title
     FROM item_reports
     WHERE id = $1 AND deleted_at IS NULL`,
    [reportId],
  );
  const report = repRes.rows[0];
  if (!report) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  if (report.user_id === reporterUserId) {
    throw new AppError("You cannot flag your own report", {
      statusCode: 400,
      code: "CANNOT_FLAG_OWN_REPORT",
    });
  }

  const client = await pool.connect();
  let caseId: string;
  let detectionJobId: string | null = null;
  try {
    await client.query("BEGIN");
    const insertRes = await client.query<{ id: string }>(
      `INSERT INTO moderation_cases (
         source_type, status, priority, target_report_id, target_user_id,
         reported_by_user_id, reason, details
       )
       VALUES ('USER_FLAG', 'OPEN', 'HIGH', $1, $2, $3, $4, $5::jsonb)
       RETURNING id`,
      [
        reportId,
        report.user_id,
        reporterUserId,
        reason,
        JSON.stringify({ reportTitle: report.title }),
      ],
    );
    caseId = insertRes.rows[0]!.id;
    detectionJobId = await recordDetectionJob(client, {
      eventType: "REPORT_FLAGGED",
      ruleCodes: ["REPEATED_USER_FLAGS"],
      targetUserId: report.user_id,
      targetReportId: reportId,
      dedupeKey: `report_flagged:${caseId}`,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    const pgErr = err as { code?: string; constraint?: string };
    if (pgErr.code === "23505" && pgErr.constraint === "uq_mod_case_open_flag") {
      throw new AppError("You already have an open flag on this report", {
        statusCode: 409,
        code: "DUPLICATE_FLAG",
      });
    }
    throw err;
  } finally {
    client.release();
  }

  void enqueueDetectionJob(detectionJobId);
  return getModerationCaseById(caseId);
}

export async function listAdminReports(filters: {
  q?: string;
  reportType?: ReportType;
  category?: ReportCategory;
  status?: ReportStatus;
  moderationStatus?: ModerationStatus;
  ownerId?: string;
  dateFrom?: string;
  dateTo?: string;
  includeDeleted?: boolean;
  isDemoStaff?: boolean;
  page: number;
  limit: number;
}): Promise<{
  items: AdminModerationReportItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const pool = getPool();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.isDemoStaff) {
    params.push(DEMO_USER_IDS);
    conditions.push(`r.user_id = ANY($${params.length}::uuid[])`);
  }

  if (!filters.includeDeleted) {
    conditions.push("r.deleted_at IS NULL");
  }
  if (filters.q) {
    params.push(`%${filters.q}%`);
    conditions.push(
      `(r.title ILIKE $${params.length} OR r.description ILIKE $${params.length} OR u.email ILIKE $${params.length})`,
    );
  }
  if (filters.reportType) {
    params.push(filters.reportType);
    conditions.push(`r.report_type = $${params.length}`);
  }
  if (filters.category) {
    params.push(filters.category);
    conditions.push(`r.category = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`r.status = $${params.length}`);
  }
  if (filters.moderationStatus) {
    params.push(filters.moderationStatus);
    conditions.push(`r.moderation_status = $${params.length}`);
  }
  if (filters.ownerId) {
    params.push(filters.ownerId);
    conditions.push(`r.user_id = $${params.length}`);
  }
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    conditions.push(`r.incident_date >= $${params.length}`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    conditions.push(`r.incident_date <= $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? conditions.join(" AND ") : "TRUE";
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM item_reports r
     INNER JOIN users u ON u.id = r.user_id
     WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<{
    id: string;
    user_id: string;
    owner_name: string;
    owner_email: string;
    report_type: ReportType;
    title: string;
    description: string;
    category: ReportCategory;
    item_brand: string | null;
    item_color: string | null;
    location_description: string;
    incident_date: Date | string;
    status: ReportStatus;
    moderation_status: ModerationStatus;
    moderation_reason: string | null;
    moderated_by_user_id: string | null;
    moderated_at: Date | null;
    deleted_at: Date | null;
    created_at: Date;
    updated_at: Date;
    open_flags_count: string;
  }>(
    `SELECT r.id, r.user_id, u.full_name AS owner_name, u.email AS owner_email,
            r.report_type, r.title, r.description, r.category,
            r.item_brand, r.item_color, r.location_description, r.incident_date,
            r.status, r.moderation_status, r.moderation_reason, r.moderated_by_user_id,
            r.moderated_at, r.deleted_at, r.created_at, r.updated_at,
            (SELECT COUNT(*)::text FROM moderation_cases mc
             WHERE mc.target_report_id = r.id
               AND mc.source_type IN ('USER_FLAG', 'AUTO_FLAG')
               AND mc.status IN ('OPEN', 'IN_REVIEW')) AS open_flags_count
     FROM item_reports r
     INNER JOIN users u ON u.id = r.user_id
     WHERE ${whereClause}
     ORDER BY r.created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  const imagesMap = await fetchReportImagesMap(rowsRes.rows.map((r) => r.id));

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      ownerName: r.owner_name,
      ownerEmail: r.owner_email,
      reportType: r.report_type,
      title: r.title,
      description: r.description,
      category: r.category,
      itemBrand: r.item_brand,
      itemColor: r.item_color,
      locationDescription: r.location_description,
      incidentDate: formatDate(r.incident_date),
      status: r.status,
      moderationStatus: r.moderation_status,
      moderationReason: r.moderation_reason,
      moderatedByUserId: r.moderated_by_user_id,
      moderatedAt: r.moderated_at ? r.moderated_at.toISOString() : null,
      deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
      images: imagesMap.get(r.id) ?? [],
      openFlagsCount: Number(r.open_flags_count),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1),
    },
  };
}

export async function getAdminReportDetail(
  reportId: string,
  actor?: { isDemoStaff?: boolean },
): Promise<{
  report: AdminModerationReportItem;
  moderationHistory: Array<{
    id: string;
    actorEmail: string;
    action: string;
    reason: string;
    createdAt: string;
  }>;
  linkedCases: ModerationCaseItem[];
}> {
  const res = await listAdminReports({
    includeDeleted: true,
    page: 1,
    limit: 1,
  });
  void res;

  const pool = getPool();
  const rowRes = await pool.query<{
    id: string;
    user_id: string;
    owner_name: string;
    owner_email: string;
    report_type: ReportType;
    title: string;
    description: string;
    category: ReportCategory;
    item_brand: string | null;
    item_color: string | null;
    location_description: string;
    incident_date: Date | string;
    status: ReportStatus;
    moderation_status: ModerationStatus;
    moderation_reason: string | null;
    moderated_by_user_id: string | null;
    moderated_at: Date | null;
    deleted_at: Date | null;
    created_at: Date;
    updated_at: Date;
    open_flags_count: string;
  }>(
    `SELECT r.id, r.user_id, u.full_name AS owner_name, u.email AS owner_email,
            r.report_type, r.title, r.description, r.category,
            r.item_brand, r.item_color, r.location_description, r.incident_date,
            r.status, r.moderation_status, r.moderation_reason, r.moderated_by_user_id,
            r.moderated_at, r.deleted_at, r.created_at, r.updated_at,
            (SELECT COUNT(*)::text FROM moderation_cases mc
             WHERE mc.target_report_id = r.id
               AND mc.source_type IN ('USER_FLAG', 'AUTO_FLAG')
               AND mc.status IN ('OPEN', 'IN_REVIEW')) AS open_flags_count
     FROM item_reports r
     INNER JOIN users u ON u.id = r.user_id
     WHERE r.id = $1`,
    [reportId],
  );
  const r = rowRes.rows[0];
  if (!r) {
    throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  if (actor?.isDemoStaff && !isDemoSeedUserId(r.user_id)) {
    throw demoIsolationError("Demo staff cannot inspect real user reports.");
  }
  const imagesMap = await fetchReportImagesMap([r.id]);

  const histRes = await pool.query<{
    id: string;
    actor_email: string;
    action: string;
    reason: string;
    created_at: Date;
  }>(
    `SELECT l.id, u.email AS actor_email, l.action, l.reason, l.created_at
     FROM admin_audit_logs l
     INNER JOIN users u ON u.id = l.actor_user_id
     WHERE l.target_type = 'REPORT' AND l.target_id = $1
     ORDER BY l.created_at DESC`,
    [reportId],
  );

  const casesRes = await listModerationQueue({
    targetReportId: reportId,
    isDemoStaff: actor?.isDemoStaff,
    page: 1,
    limit: 50,
  });

  return {
    report: {
      id: r.id,
      userId: r.user_id,
      ownerName: r.owner_name,
      ownerEmail: r.owner_email,
      reportType: r.report_type,
      title: r.title,
      description: r.description,
      category: r.category,
      itemBrand: r.item_brand,
      itemColor: r.item_color,
      locationDescription: r.location_description,
      incidentDate: formatDate(r.incident_date),
      status: r.status,
      moderationStatus: r.moderation_status,
      moderationReason: r.moderation_reason,
      moderatedByUserId: r.moderated_by_user_id,
      moderatedAt: r.moderated_at ? r.moderated_at.toISOString() : null,
      deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
      images: imagesMap.get(r.id) ?? [],
      openFlagsCount: Number(r.open_flags_count),
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    },
    moderationHistory: histRes.rows.map((h) => ({
      id: h.id,
      actorEmail: h.actor_email,
      action: h.action,
      reason: h.reason,
      createdAt: h.created_at.toISOString(),
    })),
    linkedCases: casesRes.items,
  };
}

export async function moderateReport(
  reportId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
  input: {
    action: "APPROVE" | "HIDE" | "RESTORE" | "REJECT" | "REMOVE";
    reason: string;
  },
): Promise<AdminModerationReportItem> {
  const pool = getPool();
  const client = await pool.connect();
  let shouldResolveMatches = false;

  try {
    await client.query("BEGIN");
    const repRes = await client.query<{
      id: string;
      user_id: string;
      moderation_status: ModerationStatus;
      deleted_at: Date | null;
    }>(
      `SELECT id, user_id, moderation_status, deleted_at
       FROM item_reports
       WHERE id = $1
       FOR UPDATE`,
      [reportId],
    );
    const report = repRes.rows[0];
    if (!report) {
      throw new AppError("Report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
    }
    if (actor.isDemoStaff && !isDemoSeedUserId(report.user_id)) {
      throw demoIsolationError("Demo staff cannot moderate reports belonging to real users.");
    }

    const cur = report.moderation_status;
    let nextStatus: ModerationStatus;
    let setDeletedAtSql = "";
    let incrementViolation = false;

    if (input.action === "APPROVE") {
      if (cur === "REMOVED" || cur === "APPROVED") {
        throw new AppError(`Cannot approve report from ${cur}`, {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      nextStatus = "APPROVED";
    } else if (input.action === "HIDE") {
      if (cur === "HIDDEN" || cur === "REMOVED" || cur === "REJECTED") {
        throw new AppError(`Cannot hide report from ${cur}`, {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      nextStatus = "HIDDEN";
      shouldResolveMatches = true;
    } else if (input.action === "RESTORE") {
      if (cur !== "HIDDEN" && cur !== "REJECTED" && cur !== "REMOVED" && !report.deleted_at) {
        throw new AppError("Only hidden, rejected, or removed reports can be restored", {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      nextStatus = "APPROVED";
      setDeletedAtSql = ", deleted_at = NULL";
    } else if (input.action === "REJECT") {
      if (cur === "REJECTED" || cur === "REMOVED") {
        throw new AppError(`Cannot reject report from ${cur}`, {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      nextStatus = "REJECTED";
      incrementViolation = true;
      shouldResolveMatches = true;
    } else {
      // REMOVE (soft-delete + REMOVED)
      if (cur === "REMOVED" && report.deleted_at !== null) {
        throw new AppError("Report is already removed", {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      nextStatus = "REMOVED";
      setDeletedAtSql = ", deleted_at = COALESCE(deleted_at, NOW())";
      incrementViolation = true;
      shouldResolveMatches = true;
    }

    await client.query(
      `UPDATE item_reports
       SET moderation_status = $1,
           moderation_reason = $2,
           moderated_by_user_id = $3,
           moderated_at = NOW()
           ${setDeletedAtSql}
       WHERE id = $4`,
      [nextStatus, input.reason, actor.userId, reportId],
    );

    if (incrementViolation) {
      await client.query(
        `UPDATE users
         SET policy_violation_count = policy_violation_count + 1
         WHERE id = $1`,
        [report.user_id],
      );
    }

    // Close open moderation cases linked to this report
    await client.query(
      `UPDATE moderation_cases
       SET status = 'RESOLVED',
           resolution_notes = $1,
           resolved_by_user_id = $2,
           resolved_at = NOW()
       WHERE target_report_id = $3
         AND status IN ('OPEN', 'IN_REVIEW')`,
      [`Report moderation action ${input.action}: ${input.reason}`, actor.userId, reportId],
    );

    await recordAdminAuditLog(client, {
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: `REPORT_${input.action}`,
      targetType: "REPORT",
      targetId: reportId,
      reason: input.reason,
      metadata: {
        previousModerationStatus: cur,
        nextModerationStatus: nextStatus,
      },
    });

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (shouldResolveMatches) {
    await resolveMatchesForReport(reportId);
  }

  const detail = await getAdminReportDetail(reportId);
  return detail.report;
}

export async function listModerationQueue(filters: {
  status?: ModerationCaseStatus;
  sourceType?: ModerationCaseSource;
  priority?: AlertSeverity;
  targetReportId?: string;
  isDemoStaff?: boolean;
  page: number;
  limit: number;
}): Promise<{
  items: ModerationCaseItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const pool = getPool();
  const conditions: string[] = ["TRUE"];
  const params: unknown[] = [];

  if (filters.isDemoStaff) {
    params.push(DEMO_USER_IDS);
    conditions.push(`mc.target_user_id = ANY($${params.length}::uuid[])`);
  }

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`mc.status = $${params.length}`);
  }
  if (filters.sourceType) {
    params.push(filters.sourceType);
    conditions.push(`mc.source_type = $${params.length}`);
  }
  if (filters.priority) {
    params.push(filters.priority);
    conditions.push(`mc.priority = $${params.length}`);
  }
  if (filters.targetReportId) {
    params.push(filters.targetReportId);
    conditions.push(`mc.target_report_id = $${params.length}`);
  }

  const whereClause = conditions.join(" AND ");
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM moderation_cases mc WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<{
    id: string;
    source_type: ModerationCaseSource;
    status: ModerationCaseStatus;
    priority: AlertSeverity;
    target_report_id: string | null;
    target_report_title: string | null;
    target_user_id: string | null;
    target_user_email: string | null;
    reported_by_user_id: string | null;
    reason: string;
    details: Record<string, unknown>;
    resolution_notes: string | null;
    resolved_by_user_id: string | null;
    resolved_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT mc.id, mc.source_type, mc.status, mc.priority,
            mc.target_report_id, r.title AS target_report_title,
            mc.target_user_id, u.email AS target_user_email,
            mc.reported_by_user_id, mc.reason, mc.details,
            mc.resolution_notes, mc.resolved_by_user_id, mc.resolved_at,
            mc.created_at, mc.updated_at
     FROM moderation_cases mc
     LEFT JOIN item_reports r ON r.id = mc.target_report_id
     LEFT JOIN users u ON u.id = mc.target_user_id
     WHERE ${whereClause}
     ORDER BY
       CASE mc.status WHEN 'OPEN' THEN 0 WHEN 'IN_REVIEW' THEN 1 ELSE 2 END ASC,
       CASE mc.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END ASC,
       mc.created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      sourceType: r.source_type,
      status: r.status,
      priority: r.priority,
      targetReportId: r.target_report_id,
      targetReportTitle: r.target_report_title,
      targetUserId: r.target_user_id,
      targetUserEmail: r.target_user_email,
      reportedByUserId: r.reported_by_user_id,
      reason: r.reason,
      details: r.details ?? {},
      resolutionNotes: r.resolution_notes,
      resolvedByUserId: r.resolved_by_user_id,
      resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    })),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1),
    },
  };
}

export async function getModerationCaseById(caseId: string): Promise<ModerationCaseItem> {
  const res = await getPool().query<{
    id: string;
    source_type: ModerationCaseSource;
    status: ModerationCaseStatus;
    priority: AlertSeverity;
    target_report_id: string | null;
    target_report_title: string | null;
    target_user_id: string | null;
    target_user_email: string | null;
    reported_by_user_id: string | null;
    reason: string;
    details: Record<string, unknown>;
    resolution_notes: string | null;
    resolved_by_user_id: string | null;
    resolved_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT mc.id, mc.source_type, mc.status, mc.priority,
            mc.target_report_id, r.title AS target_report_title,
            mc.target_user_id, u.email AS target_user_email,
            mc.reported_by_user_id, mc.reason, mc.details,
            mc.resolution_notes, mc.resolved_by_user_id, mc.resolved_at,
            mc.created_at, mc.updated_at
     FROM moderation_cases mc
     LEFT JOIN item_reports r ON r.id = mc.target_report_id
     LEFT JOIN users u ON u.id = mc.target_user_id
     WHERE mc.id = $1`,
    [caseId],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError("Moderation case not found", {
      statusCode: 404,
      code: "MODERATION_CASE_NOT_FOUND",
    });
  }
  return {
    id: r.id,
    sourceType: r.source_type,
    status: r.status,
    priority: r.priority,
    targetReportId: r.target_report_id,
    targetReportTitle: r.target_report_title,
    targetUserId: r.target_user_id,
    targetUserEmail: r.target_user_email,
    reportedByUserId: r.reported_by_user_id,
    reason: r.reason,
    details: r.details ?? {},
    resolutionNotes: r.resolution_notes,
    resolvedByUserId: r.resolved_by_user_id,
    resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function updateModerationCase(
  caseId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
  input: { status: "IN_REVIEW" | "RESOLVED" | "DISMISSED"; notes: string },
): Promise<ModerationCaseItem> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query<{ status: ModerationCaseStatus; target_user_id: string | null }>(
      `SELECT status, target_user_id FROM moderation_cases WHERE id = $1 FOR UPDATE`,
      [caseId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new AppError("Moderation case not found", {
        statusCode: 404,
        code: "MODERATION_CASE_NOT_FOUND",
      });
    }
    if (actor.isDemoStaff && !isDemoSeedUserId(row.target_user_id)) {
      throw demoIsolationError("Demo staff cannot update moderation cases for real users.");
    }
    if (row.status === "RESOLVED" || row.status === "DISMISSED") {
      throw new AppError(`Moderation case is already ${row.status}`, {
        statusCode: 409,
        code: "INVALID_STATE_TRANSITION",
      });
    }
    if (row.status === "IN_REVIEW" && input.status === "IN_REVIEW") {
      throw new AppError("Moderation case is already IN_REVIEW", {
        statusCode: 409,
        code: "INVALID_STATE_TRANSITION",
      });
    }

    const isTerminal = input.status === "RESOLVED" || input.status === "DISMISSED";
    await client.query(
      `UPDATE moderation_cases
       SET status = $1,
           resolution_notes = $2,
           assigned_to_user_id = COALESCE(assigned_to_user_id, $3),
           resolved_by_user_id = CASE WHEN $4 THEN $3::uuid ELSE NULL END,
           resolved_at = CASE WHEN $4 THEN NOW() ELSE NULL END
       WHERE id = $5`,
      [input.status, input.notes, actor.userId, isTerminal, caseId],
    );

    await recordAdminAuditLog(client, {
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: `MODERATION_CASE_${input.status}`,
      targetType: "MODERATION_CASE",
      targetId: caseId,
      reason: input.notes,
      metadata: { previousStatus: row.status, nextStatus: input.status },
    });

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return getModerationCaseById(caseId);
}

export async function listAdminUsers(filters: {
  q?: string;
  role?: UserRole;
  isActive?: boolean;
  minViolations?: number;
  isDemoStaff?: boolean;
  page: number;
  limit: number;
}): Promise<{
  items: AdminUserSummary[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const pool = getPool();
  const conditions: string[] = ["TRUE"];
  const params: unknown[] = [];

  if (filters.isDemoStaff) {
    params.push(DEMO_USER_IDS);
    conditions.push(`u.id = ANY($${params.length}::uuid[])`);
  }

  if (filters.q) {
    params.push(`%${filters.q}%`);
    conditions.push(`(u.email ILIKE $${params.length} OR u.full_name ILIKE $${params.length})`);
  }
  if (filters.role) {
    params.push(filters.role);
    conditions.push(`u.role = $${params.length}`);
  }
  if (filters.isActive !== undefined) {
    params.push(filters.isActive);
    conditions.push(`u.is_active = $${params.length}`);
  }
  if (filters.minViolations !== undefined) {
    params.push(filters.minViolations);
    conditions.push(`u.policy_violation_count >= $${params.length}`);
  }

  const whereClause = conditions.join(" AND ");
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM users u WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<{
    id: string;
    email: string;
    full_name: string;
    role: UserRole;
    is_active: boolean;
    is_suspended: boolean;
    email_verified_at: Date | null;
    suspended_until: Date | null;
    suspension_reason: string | null;
    policy_violation_count: number;
    report_count: string;
    claim_count: string;
    open_alerts_count: string;
    last_login_at: Date | null;
    last_activity_at: Date | null;
    created_at: Date;
    db_now: Date;
  }>(
    `SELECT u.id, u.email, u.full_name, u.role, u.is_active, u.is_suspended, u.email_verified_at,
            u.suspended_until, u.suspension_reason, u.policy_violation_count,
            u.last_login_at, u.last_activity_at, u.created_at, NOW() AS db_now,
            (SELECT COUNT(*)::text FROM item_reports r WHERE r.user_id = u.id) AS report_count,
            (SELECT COUNT(*)::text FROM claims c WHERE c.claimant_user_id = u.id) AS claim_count,
            (SELECT COUNT(*)::text FROM suspicious_activity_alerts sa
             WHERE sa.target_user_id = u.id AND sa.status IN ('OPEN', 'UNDER_REVIEW')) AS open_alerts_count
     FROM users u
     WHERE ${whereClause}
     ORDER BY u.policy_violation_count DESC, u.created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: rowsRes.rows.map((r) => {
      const currentlySuspended = isCurrentlySuspended(r);
      const currentlyEligible = isAccountEligible(r);
      return {
        id: r.id,
        email: r.email,
        fullName: r.full_name,
        role: r.role,
        isActive: r.is_active,
        isSuspended: r.is_suspended,
        isCurrentlySuspended: currentlySuspended,
        isCurrentlyEligible: currentlyEligible,
        emailVerifiedAt: r.email_verified_at ? r.email_verified_at.toISOString() : null,
        suspendedUntil: r.suspended_until ? r.suspended_until.toISOString() : null,
        suspensionReason: r.suspension_reason,
        policyViolationCount: r.policy_violation_count,
        reportCount: Number(r.report_count),
        claimCount: Number(r.claim_count),
        openAlertsCount: Number(r.open_alerts_count),
        lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
        lastActivityAt: r.last_activity_at ? r.last_activity_at.toISOString() : null,
        createdAt: r.created_at.toISOString(),
      };
    }),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1),
    },
  };
}

export async function getAdminUserDetail(userId: string, actor?: { isDemoStaff?: boolean }) {
  if (actor?.isDemoStaff && !isDemoSeedUserId(userId)) {
    throw demoIsolationError("Demo staff cannot inspect real user accounts.");
  }
  const pool = getPool();
  const userRes = await pool.query<{
    id: string;
    email: string;
    full_name: string;
    role: UserRole;
    is_active: boolean;
    is_suspended: boolean;
    email_verified_at: Date | null;
    suspended_until: Date | null;
    suspension_reason: string | null;
    policy_violation_count: number;
    report_count: string;
    claim_count: string;
    open_alerts_count: string;
    last_login_at: Date | null;
    last_activity_at: Date | null;
    created_at: Date;
    db_now: Date;
  }>(
    `SELECT u.id, u.email, u.full_name, u.role, u.is_active, u.is_suspended, u.email_verified_at,
            u.suspended_until, u.suspension_reason, u.policy_violation_count,
            u.last_login_at, u.last_activity_at, u.created_at, NOW() AS db_now,
            (SELECT COUNT(*)::text FROM item_reports r WHERE r.user_id = u.id) AS report_count,
            (SELECT COUNT(*)::text FROM claims c WHERE c.claimant_user_id = u.id) AS claim_count,
            (SELECT COUNT(*)::text FROM suspicious_activity_alerts sa
             WHERE sa.target_user_id = u.id AND sa.status IN ('OPEN', 'UNDER_REVIEW')) AS open_alerts_count
     FROM users u
     WHERE u.id = $1`,
    [userId],
  );
  const r = userRes.rows[0];
  if (!r) {
    throw new AppError("User not found", { statusCode: 404, code: "USER_NOT_FOUND" });
  }

  const reports = await listAdminReports({
    ownerId: userId,
    includeDeleted: true,
    page: 1,
    limit: 20,
  });

  const auditRes = await pool.query<{
    id: string;
    actor_email: string;
    action: string;
    reason: string;
    created_at: Date;
  }>(
    `SELECT l.id, u.email AS actor_email, l.action, l.reason, l.created_at
     FROM admin_audit_logs l
     INNER JOIN users u ON u.id = l.actor_user_id
     WHERE l.target_type = 'USER' AND l.target_id = $1
     ORDER BY l.created_at DESC
     LIMIT 25`,
    [userId],
  );

  return {
    user: {
      id: r.id,
      email: r.email,
      fullName: r.full_name,
      role: r.role,
      isActive: r.is_active,
      isSuspended: r.is_suspended,
      isCurrentlySuspended: isCurrentlySuspended(r),
      isCurrentlyEligible: isAccountEligible(r),
      emailVerifiedAt: r.email_verified_at ? r.email_verified_at.toISOString() : null,
      suspendedUntil: r.suspended_until ? r.suspended_until.toISOString() : null,
      suspensionReason: r.suspension_reason,
      policyViolationCount: r.policy_violation_count,
      reportCount: Number(r.report_count),
      claimCount: Number(r.claim_count),
      openAlertsCount: Number(r.open_alerts_count),
      lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
      lastActivityAt: r.last_activity_at ? r.last_activity_at.toISOString() : null,
      createdAt: r.created_at.toISOString(),
    } satisfies AdminUserSummary,
    recentReports: reports.items,
    auditHistory: auditRes.rows.map((a) => ({
      id: a.id,
      actorEmail: a.actor_email,
      action: a.action,
      reason: a.reason,
      createdAt: a.created_at.toISOString(),
    })),
  };
}

export async function updateUserRestriction(
  targetUserId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
  input: {
    action: "SUSPEND" | "REINSTATE";
    reason: string;
    suspendedUntil?: string | null;
    _syncHooks?: {
      onUserLockAcquired?: (client: PoolClient) => Promise<void>;
      onBeforeCommit?: (client: PoolClient) => Promise<void>;
    };
  },
): Promise<AdminUserSummary> {
  if (actor.role !== "ADMIN") {
    throw new AppError("Only administrators can suspend or reinstate accounts", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }
  if (targetUserId === actor.userId) {
    throw new AppError("You cannot suspend or reinstate your own account", {
      statusCode: 400,
      code: "CANNOT_MODIFY_SELF",
    });
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const targetRes = await client.query<{
      id: string;
      email: string;
      role: UserRole;
      is_active: boolean;
      is_suspended: boolean;
      suspended_until: Date | null;
      db_now: Date;
    }>(
      `SELECT id, email, role, is_active, is_suspended, suspended_until, NOW() AS db_now
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [targetUserId],
    );
    const target = targetRes.rows[0];
    if (!target) {
      throw new AppError("User not found", { statusCode: 404, code: "USER_NOT_FOUND" });
    }
    if (target.role === "ADMIN") {
      throw new AppError("Cannot suspend or modify another administrator account", {
        statusCode: 403,
        code: "FORBIDDEN",
      });
    }
    if (actor.isDemoStaff && !isDemoSeedUserId(target.id)) {
      throw demoIsolationError("Demo administrator cannot suspend or reinstate real user accounts.");
    }
    if (input.action === "SUSPEND" && PROTECTED_PRIMARY_DEMO_EMAILS.has(target.email.toLowerCase())) {
      throw new AppError(
        "Primary shared demo login accounts cannot be suspended. Test suspension on secondary demo users instead.",
        { statusCode: 403, code: "DEMO_ACCOUNT_PROTECTED" },
      );
    }

    if (input._syncHooks?.onUserLockAcquired) {
      await input._syncHooks.onUserLockAcquired(client);
    }

    const currentlySuspended = isCurrentlySuspended(target);

    if (input.action === "SUSPEND") {
      if (currentlySuspended) {
        throw new AppError("User is already suspended", {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      if (input.suspendedUntil && new Date(input.suspendedUntil).getTime() <= target.db_now.getTime()) {
        throw new AppError("Suspension expiry timestamp must be in the future", {
          statusCode: 400,
          code: "INVALID_SUSPENSION_EXPIRY",
        });
      }
      await client.query(
        `UPDATE users
         SET is_suspended = TRUE,
             suspended_until = $1,
             suspension_reason = $2
         WHERE id = $3`,
        [input.suspendedUntil ?? null, input.reason, targetUserId],
      );
      await client.query(
        `UPDATE refresh_sessions
         SET revoked_at = NOW()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [targetUserId],
      );
    } else {
      if (!target.is_suspended) {
        throw new AppError("User is not currently suspended", {
          statusCode: 409,
          code: "INVALID_STATE_TRANSITION",
        });
      }
      await client.query(
        `UPDATE users
         SET is_suspended = FALSE,
             suspended_until = NULL,
             suspension_reason = NULL
         WHERE id = $1`,
        [targetUserId],
      );
    }

    await recordAdminAuditLog(client, {
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: `USER_${input.action}`,
      targetType: "USER",
      targetId: targetUserId,
      reason: input.reason,
      metadata: {
        suspendedUntil: input.suspendedUntil ?? null,
        previousIsSuspended: target.is_suspended,
        previousIsActive: target.is_active,
      },
    });

    if (input._syncHooks?.onBeforeCommit) {
      await input._syncHooks.onBeforeCommit(client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const detail = await getAdminUserDetail(targetUserId);
  return detail.user;
}
