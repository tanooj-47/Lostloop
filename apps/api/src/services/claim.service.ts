import type {
  ClaimDetail,
  ClaimEvidenceAttachment,
  ClaimEvidencePayload,
  ClaimStatus,
  ClaimSummary,
  HandoverStatus,
  ReportStatus,
  UserRole,
} from "@lostloop/shared";
import { getEnv } from "../config/env.js";
import { getPool } from "../db/pool.js";
import { AppError } from "../errors/app-error.js";
import { canActAsStaffOnTarget } from "../utils/demo-isolation.js";
import { detectValidatedImageType } from "../utils/image-validation.js";
import { createHandoverForApprovedClaim } from "./handover.service.js";
import { markMatchClaimSubmitted, resolveMatchesForReport } from "./matching/matching.service.js";
import { recordNotificationEvent } from "./notifications/notification.service.js";
import { enqueueDetectionJob, recordDetectionJob } from "./admin/detection-queue.service.js";
import {
  enqueueNotificationOutbox,
  enqueueNotificationOutboxBatch,
} from "./notifications/queue.js";
import { getEvidenceStorageProvider } from "./storage/index.js";

interface ClaimJoinedRow {
  id: string;
  report_id: string;
  report_title: string;
  report_status: ReportStatus;
  report_location: string;
  report_owner_id: string;
  claimant_user_id: string;
  claimant_name: string;
  linked_lost_report_id: string | null;
  linked_lost_report_title: string | null;
  description: string;
  identifying_details: string;
  status: ClaimStatus;
  reviewer_user_id: string | null;
  reviewer_notes: string | null;
  submitted_at: Date;
  reviewed_at: Date | null;
  updated_at: Date;
  handover_id?: string | null;
  handover_status?: HandoverStatus | null;
}

interface ClaimAttachmentRow {
  id: string;
  claim_id: string;
  storage_key: string;
  mime_type: string;
  file_size: number;
  created_at: Date;
}

const CLAIM_SELECT_SQL = `
  SELECT
    c.id,
    c.report_id,
    fr.title AS report_title,
    fr.status AS report_status,
    fr.location_description AS report_location,
    fr.user_id AS report_owner_id,
    c.claimant_user_id,
    cu.full_name AS claimant_name,
    c.linked_lost_report_id,
    lr.title AS linked_lost_report_title,
    c.description,
    c.identifying_details,
    c.status,
    c.reviewer_user_id,
    c.reviewer_notes,
    c.submitted_at,
    c.reviewed_at,
    c.updated_at,
    h.id AS handover_id,
    h.status AS handover_status
  FROM claims c
  INNER JOIN item_reports fr ON fr.id = c.report_id
  INNER JOIN users cu ON cu.id = c.claimant_user_id
  LEFT JOIN item_reports lr ON lr.id = c.linked_lost_report_id AND lr.deleted_at IS NULL
  LEFT JOIN item_handovers h ON h.claim_id = c.id AND h.status <> 'CANCELLED'
`;

function mapClaimSummary(row: ClaimJoinedRow): ClaimSummary {
  return {
    id: row.id,
    reportId: row.report_id,
    reportTitle: row.report_title,
    reportStatus: row.report_status,
    reportLocation: row.report_location,
    linkedLostReportId: row.linked_lost_report_id,
    linkedLostReportTitle: row.linked_lost_report_title,
    claimantName: row.claimant_name,
    status: row.status,
    reviewerNotes: row.reviewer_notes,
    submittedAt: row.submitted_at.toISOString(),
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    updatedAt: row.updated_at.toISOString(),
    handoverId: row.handover_id ?? null,
    handoverStatus: row.handover_status ?? null,
  };
}

function mapAttachment(row: ClaimAttachmentRow): ClaimEvidenceAttachment {
  return {
    id: row.id,
    claimId: row.claim_id,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    url: `/api/v1/claims/${row.claim_id}/evidence/${row.id}`,
    createdAt: row.created_at.toISOString(),
  };
}

async function fetchAttachmentsForClaim(claimId: string): Promise<ClaimEvidenceAttachment[]> {
  const pool = getPool();
  const res = await pool.query<ClaimAttachmentRow>(
    `SELECT id, claim_id, storage_key, mime_type, file_size, created_at
     FROM claim_evidence_attachments
     WHERE claim_id = $1
     ORDER BY created_at ASC`,
    [claimId],
  );
  return res.rows.map(mapAttachment);
}

function assertClaimParticipantOrStaff(
  row: { claimant_user_id: string; report_owner_id: string },
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
): { isClaimant: boolean; canReview: boolean } {
  const isClaimant = row.claimant_user_id === actor.userId;
  const isReportOwner = row.report_owner_id === actor.userId;
  const isStaff = canActAsStaffOnTarget(actor, row.claimant_user_id, row.report_owner_id);

  if (!isClaimant && !isReportOwner && !isStaff) {
    throw new AppError("You do not have permission to access this claim", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  return {
    isClaimant,
    canReview: (isReportOwner || isStaff) && !isClaimant,
  };
}

export async function submitClaim(
  claimantUserId: string,
  input: {
    reportId: string;
    description: string;
    identifyingDetails: string;
    linkedLostReportId?: string | null;
  },
): Promise<ClaimDetail> {
  const pool = getPool();

  const userRes = await pool.query<{ email_verified_at: Date | null; is_active: boolean }>(
    "SELECT email_verified_at, is_active FROM users WHERE id = $1",
    [claimantUserId],
  );
  const user = userRes.rows[0];
  if (!user || !user.is_active) {
    throw new AppError("Account is inactive", { statusCode: 403, code: "ACCOUNT_INACTIVE" });
  }
  if (!user.email_verified_at) {
    throw new AppError("You must verify your email before submitting a claim", {
      statusCode: 403,
      code: "EMAIL_NOT_VERIFIED",
    });
  }

  const reportRes = await pool.query<{
    id: string;
    user_id: string;
    title: string;
    report_type: string;
    status: string;
  }>(
    `SELECT id, user_id, title, report_type, status
     FROM item_reports
     WHERE id = $1 AND deleted_at IS NULL`,
    [input.reportId],
  );
  const report = reportRes.rows[0];
  if (!report) {
    throw new AppError("FOUND report not found", { statusCode: 404, code: "REPORT_NOT_FOUND" });
  }
  if (report.report_type !== "FOUND") {
    throw new AppError("Ownership claims can only be submitted against FOUND reports", {
      statusCode: 400,
      code: "INVALID_REPORT_TYPE_FOR_CLAIM",
    });
  }
  if (report.status !== "OPEN") {
    throw new AppError("Claims cannot be submitted against a CLOSED report", {
      statusCode: 400,
      code: "REPORT_CLOSED",
    });
  }
  if (report.user_id === claimantUserId) {
    throw new AppError("You cannot submit a claim against your own FOUND report", {
      statusCode: 403,
      code: "CANNOT_CLAIM_OWN_REPORT",
    });
  }

  if (input.linkedLostReportId) {
    const lostRes = await pool.query<{ id: string; user_id: string; report_type: string }>(
      `SELECT id, user_id, report_type
       FROM item_reports
       WHERE id = $1 AND deleted_at IS NULL`,
      [input.linkedLostReportId],
    );
    const lostReport = lostRes.rows[0];
    if (!lostReport || lostReport.user_id !== claimantUserId || lostReport.report_type !== "LOST") {
      throw new AppError("Linked report must be an existing LOST report belonging to you", {
        statusCode: 400,
        code: "INVALID_LINKED_LOST_REPORT",
      });
    }
  }

  let insertedId: string;
  let outboxId: string | null = null;
  let detectionJobId: string | null = null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const insertRes = await client.query<{ id: string }>(
      `INSERT INTO claims (report_id, claimant_user_id, linked_lost_report_id, description, identifying_details)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        input.reportId,
        claimantUserId,
        input.linkedLostReportId ?? null,
        input.description.trim(),
        input.identifyingDetails.trim(),
      ],
    );
    insertedId = insertRes.rows[0]!.id;

    const notif = await recordNotificationEvent(client, {
      recipientUserId: report.user_id,
      type: "NEW_CLAIM",
      title: "New Ownership Claim Received",
      message: `Someone submitted an ownership claim for your found report "${report.title}". Review the private evidence in LostLoop.`,
      dedupeKey: `claim_submitted:${insertedId}`,
      relatedReportId: report.id,
      relatedClaimId: insertedId,
      emailSubject: `LostLoop: New ownership claim for "${report.title}"`,
      actionPath: `/claims/${insertedId}`,
      actionLabel: "Review Ownership Claim",
    });
    outboxId = notif.outboxId;
    detectionJobId = await recordDetectionJob(client, {
      eventType: "CLAIM_SUBMITTED",
      ruleCodes: ["BROAD_MULTI_CATEGORY_CLAIMS"],
      targetUserId: claimantUserId,
      targetReportId: report.id,
      dedupeKey: `claim_submitted:${insertedId}`,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    if ((err as { code?: string }).code === "23505") {
      throw new AppError("You already have a pending claim for this FOUND report", {
        statusCode: 409,
        code: "DUPLICATE_PENDING_CLAIM",
      });
    }
    throw err;
  } finally {
    client.release();
  }

  await enqueueNotificationOutbox(outboxId);
  await enqueueDetectionJob(detectionJobId);
  await markMatchClaimSubmitted(input.reportId, input.linkedLostReportId);
  return getClaimById(insertedId, { userId: claimantUserId, role: "USER" });
}

export async function addClaimEvidence(
  claimId: string,
  claimantUserId: string,
  files: Array<{ buffer: Buffer; size: number }>,
): Promise<ClaimEvidenceAttachment[]> {
  if (files.length === 0) {
    throw new AppError("At least one evidence file is required", {
      statusCode: 400,
      code: "NO_EVIDENCE_FILES",
    });
  }

  const env = getEnv();
  const pool = getPool();
  const storage = getEvidenceStorageProvider();

  const claimRes = await pool.query<{ id: string; claimant_user_id: string; status: ClaimStatus }>(
    "SELECT id, claimant_user_id, status FROM claims WHERE id = $1",
    [claimId],
  );
  const claim = claimRes.rows[0];
  if (!claim) {
    throw new AppError("Claim not found", { statusCode: 404, code: "CLAIM_NOT_FOUND" });
  }
  if (claim.claimant_user_id !== claimantUserId) {
    throw new AppError("Only the claimant can upload evidence for this claim", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }
  if (claim.status !== "PENDING") {
    throw new AppError("Evidence can only be added to PENDING claims", {
      statusCode: 400,
      code: "CLAIM_NOT_PENDING",
    });
  }

  const countRes = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM claim_evidence_attachments WHERE claim_id = $1",
    [claimId],
  );
  const existingCount = Number(countRes.rows[0]?.count ?? 0);
  if (existingCount + files.length > env.MAX_EVIDENCE_FILES_PER_CLAIM) {
    throw new AppError(
      `A claim can have at most ${env.MAX_EVIDENCE_FILES_PER_CLAIM} evidence attachments`,
      { statusCode: 400, code: "MAX_EVIDENCE_EXCEEDED" },
    );
  }

  const validated = files.map((file) => {
    if (file.size <= 0 || file.size > env.MAX_IMAGE_SIZE_BYTES) {
      throw new AppError(
        `Evidence file size must be between 1 byte and ${env.MAX_IMAGE_SIZE_BYTES} bytes`,
        { statusCode: 400, code: "INVALID_IMAGE_SIZE" },
      );
    }
    const detected = detectValidatedImageType(file.buffer);
    if (!detected) {
      throw new AppError(
        "Unsupported or invalid evidence image. Allowed formats: JPEG, PNG, WebP.",
        { statusCode: 400, code: "INVALID_IMAGE_FILE" },
      );
    }
    return { buffer: file.buffer, size: file.size, ...detected };
  });

  const savedKeys: string[] = [];
  const inserted: ClaimEvidenceAttachment[] = [];
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    for (const file of validated) {
      const storageKey = await storage.saveImage(file.buffer, file.extension);
      savedKeys.push(storageKey);

      const res = await client.query<ClaimAttachmentRow>(
        `INSERT INTO claim_evidence_attachments (claim_id, storage_key, mime_type, file_size)
         VALUES ($1, $2, $3, $4)
         RETURNING id, claim_id, storage_key, mime_type, file_size, created_at`,
        [claimId, storageKey, file.mimeType, file.size],
      );
      inserted.push(mapAttachment(res.rows[0]!));
    }
    await client.query("COMMIT");
    return inserted;
  } catch (err) {
    await client.query("ROLLBACK");
    await Promise.all(savedKeys.map((key) => storage.deleteImage(key)));
    throw err;
  } finally {
    client.release();
  }
}

export async function listMyClaims(
  claimantUserId: string,
  status?: ClaimStatus,
): Promise<ClaimSummary[]> {
  const pool = getPool();
  const params: unknown[] = [claimantUserId];
  let statusClause = "";
  if (status) {
    params.push(status);
    statusClause = `AND c.status = $${params.length}`;
  }

  const res = await pool.query<ClaimJoinedRow>(
    `${CLAIM_SELECT_SQL}
     WHERE c.claimant_user_id = $1 AND fr.deleted_at IS NULL ${statusClause}
     ORDER BY c.submitted_at DESC`,
    params,
  );
  return res.rows.map(mapClaimSummary);
}

export async function listClaimsReceived(
  ownerUserId: string,
  status?: ClaimStatus,
): Promise<ClaimSummary[]> {
  const pool = getPool();
  const params: unknown[] = [ownerUserId];
  let statusClause = "";
  if (status) {
    params.push(status);
    statusClause = `AND c.status = $${params.length}`;
  }

  const res = await pool.query<ClaimJoinedRow>(
    `${CLAIM_SELECT_SQL}
     WHERE fr.user_id = $1 AND fr.deleted_at IS NULL ${statusClause}
     ORDER BY c.submitted_at DESC`,
    params,
  );
  return res.rows.map(mapClaimSummary);
}

export async function listReportClaims(
  reportId: string,
  actor: { userId: string; role: UserRole },
): Promise<ClaimSummary[]> {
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
    throw new AppError("Only the FOUND report owner can view claims for this report", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  const res = await pool.query<ClaimJoinedRow>(
    `${CLAIM_SELECT_SQL}
     WHERE c.report_id = $1 AND fr.deleted_at IS NULL
     ORDER BY c.submitted_at DESC`,
    [reportId],
  );
  return res.rows.map(mapClaimSummary);
}

export async function getClaimById(
  claimId: string,
  actor: { userId: string; role: UserRole },
): Promise<ClaimDetail> {
  const pool = getPool();
  const res = await pool.query<ClaimJoinedRow>(
    `${CLAIM_SELECT_SQL}
     WHERE c.id = $1 AND fr.deleted_at IS NULL`,
    [claimId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("Claim not found", { statusCode: 404, code: "CLAIM_NOT_FOUND" });
  }

  const access = assertClaimParticipantOrStaff(row, actor);
  const attachments = await fetchAttachmentsForClaim(row.id);

  return {
    ...mapClaimSummary(row),
    description: row.description,
    identifyingDetails: row.identifying_details,
    attachments,
    isClaimant: access.isClaimant,
    canReview: access.canReview && row.status === "PENDING",
  };
}

export async function getClaimEvidence(
  claimId: string,
  actor: { userId: string; role: UserRole },
): Promise<ClaimEvidencePayload> {
  const detail = await getClaimById(claimId, actor);
  return {
    claimId: detail.id,
    description: detail.description,
    identifyingDetails: detail.identifyingDetails,
    attachments: detail.attachments,
  };
}

export async function getClaimEvidenceAttachmentContent(
  claimId: string,
  attachmentId: string,
  actor: { userId: string; role: UserRole },
): Promise<{ buffer: Buffer; mimeType: string }> {
  const pool = getPool();
  const res = await pool.query<{
    claimant_user_id: string;
    report_owner_id: string;
    storage_key: string;
    mime_type: string;
  }>(
    `SELECT c.claimant_user_id, fr.user_id AS report_owner_id, cea.storage_key, cea.mime_type
     FROM claim_evidence_attachments cea
     INNER JOIN claims c ON c.id = cea.claim_id
     INNER JOIN item_reports fr ON fr.id = c.report_id
     WHERE cea.id = $1 AND cea.claim_id = $2 AND fr.deleted_at IS NULL`,
    [attachmentId, claimId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError("Evidence attachment not found", {
      statusCode: 404,
      code: "EVIDENCE_NOT_FOUND",
    });
  }

  assertClaimParticipantOrStaff(row, actor);
  const buffer = await getEvidenceStorageProvider().readImage(row.storage_key);
  return { buffer, mimeType: row.mime_type };
}

export async function withdrawClaim(claimId: string, claimantUserId: string): Promise<ClaimDetail> {
  const pool = getPool();
  const client = await pool.connect();

  let outboxId: string | null = null;
  try {
    await client.query("BEGIN");

    const res = await client.query<{
      id: string;
      report_id: string;
      claimant_user_id: string;
      status: ClaimStatus;
    }>(
      "SELECT id, report_id, claimant_user_id, status FROM claims WHERE id = $1 FOR UPDATE",
      [claimId],
    );
    const claim = res.rows[0];
    if (!claim) {
      throw new AppError("Claim not found", { statusCode: 404, code: "CLAIM_NOT_FOUND" });
    }
    if (claim.claimant_user_id !== claimantUserId) {
      throw new AppError("Only the claimant can withdraw this claim", {
        statusCode: 403,
        code: "FORBIDDEN",
      });
    }
    if (claim.status !== "PENDING") {
      throw new AppError("Only PENDING claims can be withdrawn", {
        statusCode: 400,
        code: "CLAIM_NOT_PENDING",
      });
    }

    await client.query("UPDATE claims SET status = 'WITHDRAWN' WHERE id = $1", [claimId]);

    const reportRes = await client.query<{ user_id: string; title: string }>(
      "SELECT user_id, title FROM item_reports WHERE id = $1",
      [claim.report_id],
    );
    const foundReport = reportRes.rows[0];
    if (foundReport && foundReport.user_id !== claimantUserId) {
      const notif = await recordNotificationEvent(client, {
        recipientUserId: foundReport.user_id,
        type: "CLAIM_WITHDRAWN",
        title: "Ownership Claim Withdrawn",
        message: `A pending ownership claim on your found report "${foundReport.title}" was withdrawn by the claimant.`,
        dedupeKey: `claim_withdrawn:${claimId}`,
        relatedReportId: claim.report_id,
        relatedClaimId: claimId,
        emailSubject: `LostLoop: Claim withdrawn for "${foundReport.title}"`,
        actionPath: `/claims/${claimId}`,
        actionLabel: "View Claim Details",
      });
      outboxId = notif.outboxId;
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await enqueueNotificationOutbox(outboxId);
  return getClaimById(claimId, { userId: claimantUserId, role: "USER" });
}

export async function decideClaim(
  claimId: string,
  actor: { userId: string; role: UserRole },
  input: { decision: "APPROVED" | "REJECTED"; reviewerNotes?: string | null },
): Promise<ClaimDetail> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const claimLookup = await client.query<{ report_id: string }>(
      "SELECT report_id FROM claims WHERE id = $1",
      [claimId],
    );
    const lookupRow = claimLookup.rows[0];
    if (!lookupRow) {
      throw new AppError("Claim not found", { statusCode: 404, code: "CLAIM_NOT_FOUND" });
    }

    // Lock parent report first to prevent deadlocks under concurrent claim decisions
    const reportRes = await client.query<{
      id: string;
      user_id: string;
      title: string;
      status: ReportStatus;
    }>(
      "SELECT id, user_id, title, status FROM item_reports WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
      [lookupRow.report_id],
    );
    const report = reportRes.rows[0];
    if (!report) {
      throw new AppError("Associated FOUND report not found", {
        statusCode: 404,
        code: "REPORT_NOT_FOUND",
      });
    }

    const claimRes = await client.query<{
      id: string;
      report_id: string;
      claimant_user_id: string;
      status: ClaimStatus;
    }>("SELECT id, report_id, claimant_user_id, status FROM claims WHERE id = $1 FOR UPDATE", [
      claimId,
    ]);
    const claim = claimRes.rows[0];
    if (!claim) {
      throw new AppError("Claim not found", { statusCode: 404, code: "CLAIM_NOT_FOUND" });
    }

    const isStaff = canActAsStaffOnTarget(actor, report.user_id, claim.claimant_user_id);
    if (report.user_id !== actor.userId && !isStaff) {
      throw new AppError("Only the FOUND report owner can review this claim", {
        statusCode: 403,
        code: "FORBIDDEN",
      });
    }
    if (claim.claimant_user_id === actor.userId) {
      throw new AppError("Claimants cannot decide their own claim", {
        statusCode: 403,
        code: "CANNOT_DECIDE_OWN_CLAIM",
      });
    }
    if (claim.status !== "PENDING") {
      throw new AppError("This claim has already been resolved", {
        statusCode: 400,
        code: "CLAIM_ALREADY_RESOLVED",
      });
    }
    if (report.status !== "OPEN") {
      throw new AppError("Cannot decide a claim on a CLOSED report", {
        statusCode: 400,
        code: "REPORT_CLOSED",
      });
    }

    const notes = input.reviewerNotes ? input.reviewerNotes.trim() : null;

    await client.query(
      `UPDATE claims
       SET status = $1, reviewer_user_id = $2, reviewer_notes = $3, reviewed_at = NOW()
       WHERE id = $4`,
      [input.decision, actor.userId, notes, claimId],
    );

    const outboxIds: Array<string | null> = [];
    const decisionNotif = await recordNotificationEvent(client, {
      recipientUserId: claim.claimant_user_id,
      type: input.decision === "APPROVED" ? "CLAIM_APPROVED" : "CLAIM_REJECTED",
      title:
        input.decision === "APPROVED"
          ? "Ownership Claim Approved"
          : "Ownership Claim Rejected",
      message:
        input.decision === "APPROVED"
          ? `Your ownership claim for "${report.title}" was approved.`
          : `Your ownership claim for "${report.title}" was not approved.`,
      dedupeKey: `claim_decision:${claimId}:${input.decision}`,
      relatedReportId: report.id,
      relatedClaimId: claimId,
      emailSubject:
        input.decision === "APPROVED"
          ? `LostLoop: Your claim for "${report.title}" was approved`
          : `LostLoop: Update on your claim for "${report.title}"`,
      actionPath: `/claims/${claimId}`,
      actionLabel: "View Claim Status",
    });
    outboxIds.push(decisionNotif.outboxId);

    if (input.decision === "APPROVED") {
      await client.query("UPDATE item_reports SET status = 'PENDING_RETURN' WHERE id = $1", [
        report.id,
      ]);

      const handoverResult = await createHandoverForApprovedClaim(client, {
        claimId,
        reportId: report.id,
        reportTitle: report.title,
        finderUserId: report.user_id,
        claimantUserId: claim.claimant_user_id,
      });
      outboxIds.push(...handoverResult.outboxIds);

      const rejectedOthers = await client.query<{ id: string; claimant_user_id: string }>(
        `UPDATE claims
         SET status = 'REJECTED',
             reviewer_user_id = $1,
             reviewer_notes = 'Automatically closed because another ownership claim was approved for this item.',
             reviewed_at = NOW()
         WHERE report_id = $2 AND id <> $3 AND status = 'PENDING'
         RETURNING id, claimant_user_id`,
        [actor.userId, report.id, claimId],
      );

      for (const other of rejectedOthers.rows) {
        const otherNotif = await recordNotificationEvent(client, {
          recipientUserId: other.claimant_user_id,
          type: "CLAIM_REJECTED",
          title: "Ownership Claim Closed",
          message: `Your ownership claim for "${report.title}" was closed because another claim for this item was approved.`,
          dedupeKey: `claim_decision:${other.id}:REJECTED`,
          relatedReportId: report.id,
          relatedClaimId: other.id,
          emailSubject: `LostLoop: Update on your claim for "${report.title}"`,
          actionPath: `/claims/${other.id}`,
          actionLabel: "View Claim Status",
        });
        outboxIds.push(otherNotif.outboxId);
      }
    }

    let detectionJobId: string | null = null;
    if (input.decision === "REJECTED") {
      detectionJobId = await recordDetectionJob(client, {
        eventType: "CLAIM_REJECTED",
        ruleCodes: ["EXCESSIVE_REJECTED_CLAIMS"],
        targetUserId: claim.claimant_user_id,
        targetReportId: report.id,
        dedupeKey: `claim_rejected:${claimId}`,
      });
    }

    await client.query("COMMIT");
    await enqueueNotificationOutboxBatch(outboxIds);
    await enqueueDetectionJob(detectionJobId);
    if (input.decision === "APPROVED") {
      await resolveMatchesForReport(report.id);
    }
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return getClaimById(claimId, actor);
}
