import type {
  HandoverItem,
  HandoverResolutionOutcome,
  HandoverStatus,
  ReportCategory,
  ReportStatus,
  UserRole,
} from "@lostloop/shared";
import type { PoolClient } from "pg";
import { getPool } from "../db/pool.js";
import { AppError } from "../errors/app-error.js";
import { canActAsStaffOnTarget, DEMO_USER_IDS, demoIsolationError } from "../utils/demo-isolation.js";
import { recordNotificationEvent } from "./notifications/notification.service.js";
import { enqueueNotificationOutboxBatch } from "./notifications/queue.js";

interface HandoverJoinedRow {
  id: string;
  claim_id: string;
  report_id: string;
  report_title: string;
  report_category: ReportCategory;
  report_status: ReportStatus;
  report_location_description: string;
  report_incident_date: Date | string;
  report_image_id: string | null;
  finder_user_id: string;
  finder_name: string;
  claimant_user_id: string;
  claimant_name: string;
  status: HandoverStatus;
  finder_confirmed_at: Date | null;
  claimant_confirmed_at: Date | null;
  proposed_handover_at: Date | null;
  handover_notes: string | null;
  dispute_reason: string | null;
  disputed_by_user_id: string | null;
  disputed_at: Date | null;
  resolved_by_user_id: string | null;
  resolution_outcome: HandoverResolutionOutcome | null;
  resolution_notes: string | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface HandoverLockRow {
  id: string;
  claim_id: string;
  report_id: string;
  finder_user_id: string;
  claimant_user_id: string;
  status: HandoverStatus;
  finder_confirmed_at: Date | null;
  claimant_confirmed_at: Date | null;
}

function formatDate(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}

function mapHandoverRow(
  row: HandoverJoinedRow,
  actor: { userId: string; role: UserRole },
): HandoverItem {
  const isStaff = actor.role === "ADMIN" || actor.role === "MODERATOR";
  const viewerRole: HandoverItem["viewerRole"] =
    row.finder_user_id === actor.userId
      ? "FINDER"
      : row.claimant_user_id === actor.userId
        ? "CLAIMANT"
        : "MODERATOR";

  return {
    id: row.id,
    claimId: row.claim_id,
    reportId: row.report_id,
    reportTitle: row.report_title,
    reportCategory: row.report_category,
    reportStatus: row.report_status,
    reportLocationDescription: row.report_location_description,
    reportIncidentDate: formatDate(row.report_incident_date),
    reportImageUrl: row.report_image_id
      ? `/api/v1/reports/${row.report_id}/images/${row.report_image_id}`
      : null,
    finderUserId: row.finder_user_id,
    finderName: row.finder_name,
    claimantUserId: row.claimant_user_id,
    claimantName: row.claimant_name,
    viewerRole,
    status: row.status,
    finderConfirmedAt: row.finder_confirmed_at ? row.finder_confirmed_at.toISOString() : null,
    claimantConfirmedAt: row.claimant_confirmed_at ? row.claimant_confirmed_at.toISOString() : null,
    proposedHandoverAt: row.proposed_handover_at ? row.proposed_handover_at.toISOString() : null,
    handoverNotes: row.handover_notes,
    disputeReason: row.dispute_reason,
    disputedByUserId: row.disputed_by_user_id,
    disputedAt: row.disputed_at ? row.disputed_at.toISOString() : null,
    resolvedByUserId: row.resolved_by_user_id,
    resolutionOutcome: row.resolution_outcome,
    ...(isStaff ? { resolutionNotes: row.resolution_notes } : {}),
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const HANDOVER_SELECT_SQL = `
  SELECT h.id, h.claim_id, h.report_id,
         r.title AS report_title, r.category AS report_category, r.status AS report_status,
         r.location_description AS report_location_description, r.incident_date AS report_incident_date,
         (SELECT ri.id FROM report_images ri WHERE ri.report_id = r.id ORDER BY ri.display_order ASC, ri.created_at ASC LIMIT 1) AS report_image_id,
         h.finder_user_id, fu.full_name AS finder_name,
         h.claimant_user_id, cu.full_name AS claimant_name,
         h.status, h.finder_confirmed_at, h.claimant_confirmed_at,
         h.proposed_handover_at, h.handover_notes,
         h.dispute_reason, h.disputed_by_user_id, h.disputed_at,
         h.resolved_by_user_id, h.resolution_outcome, h.resolution_notes, h.resolved_at,
         h.created_at, h.updated_at
  FROM item_handovers h
  INNER JOIN item_reports r ON r.id = h.report_id
  INNER JOIN users fu ON fu.id = h.finder_user_id
  INNER JOIN users cu ON cu.id = h.claimant_user_id
`;

export async function createHandoverForApprovedClaim(
  client: PoolClient,
  params: {
    claimId: string;
    reportId: string;
    reportTitle: string;
    finderUserId: string;
    claimantUserId: string;
  },
): Promise<{ handoverId: string; outboxIds: Array<string | null> }> {
  const insertRes = await client.query<{ id: string }>(
    `INSERT INTO item_handovers (claim_id, report_id, finder_user_id, claimant_user_id, status)
     VALUES ($1, $2, $3, $4, 'PENDING_HANDOVER')
     RETURNING id`,
    [params.claimId, params.reportId, params.finderUserId, params.claimantUserId],
  );
  const handoverId = insertRes.rows[0]!.id;

  const finderNotif = await recordNotificationEvent(client, {
    recipientUserId: params.finderUserId,
    type: "HANDOVER_REQUIRED",
    title: "Handover Confirmation Required",
    message: `You approved the claim for "${params.reportTitle}". Confirm physical handover once you return the item.`,
    dedupeKey: `handover_required:${handoverId}`,
    relatedReportId: params.reportId,
    relatedClaimId: params.claimId,
    relatedHandoverId: handoverId,
    emailSubject: `LostLoop: Handover confirmation required for "${params.reportTitle}"`,
    actionPath: `/handovers/${handoverId}`,
    actionLabel: "Manage Handover",
  });

  const claimantNotif = await recordNotificationEvent(client, {
    recipientUserId: params.claimantUserId,
    type: "HANDOVER_REQUIRED",
    title: "Handover Confirmation Required",
    message: `Your claim for "${params.reportTitle}" was approved. Confirm receipt in LostLoop after receiving your item.`,
    dedupeKey: `handover_required:${handoverId}`,
    relatedReportId: params.reportId,
    relatedClaimId: params.claimId,
    relatedHandoverId: handoverId,
    emailSubject: `LostLoop: Confirm receipt for "${params.reportTitle}"`,
    actionPath: `/handovers/${handoverId}`,
    actionLabel: "View Handover",
  });

  return {
    handoverId,
    outboxIds: [finderNotif.outboxId, claimantNotif.outboxId],
  };
}

export async function listUserHandovers(
  userId: string,
  options?: { status?: HandoverStatus },
): Promise<HandoverItem[]> {
  const pool = getPool();
  const params: unknown[] = [userId];
  let statusClause = "";
  if (options?.status) {
    params.push(options.status);
    statusClause = `AND h.status = $${params.length}`;
  }

  const res = await pool.query<HandoverJoinedRow>(
    `${HANDOVER_SELECT_SQL}
     WHERE (h.finder_user_id = $1 OR h.claimant_user_id = $1)
       ${statusClause}
     ORDER BY h.updated_at DESC, h.created_at DESC`,
    params,
  );

  return res.rows.map((row) => mapHandoverRow(row, { userId, role: "USER" }));
}

export async function listDisputedHandoversForModerator(
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
): Promise<HandoverItem[]> {
  if (actor.role !== "MODERATOR" && actor.role !== "ADMIN") {
    throw new AppError("Moderator privileges required", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  const pool = getPool();
  const demoFilter = actor.isDemoStaff
    ? "AND h.finder_user_id = ANY($1::uuid[]) AND h.claimant_user_id = ANY($1::uuid[])"
    : "";
  const params = actor.isDemoStaff ? [DEMO_USER_IDS] : [];
  const res = await pool.query<HandoverJoinedRow>(
    `${HANDOVER_SELECT_SQL}
     WHERE h.status = 'DISPUTED'
     ${demoFilter}
     ORDER BY h.disputed_at DESC NULLS LAST, h.updated_at DESC`,
    params,
  );

  return res.rows.map((row) => mapHandoverRow(row, actor));
}

export async function getHandoverById(
  handoverId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
): Promise<HandoverItem> {
  const pool = getPool();
  const res = await pool.query<HandoverJoinedRow>(
    `${HANDOVER_SELECT_SQL}
     WHERE h.id = $1`,
    [handoverId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("Handover not found", {
      statusCode: 404,
      code: "HANDOVER_NOT_FOUND",
    });
  }

  const isStaff = canActAsStaffOnTarget(actor, row.finder_user_id, row.claimant_user_id);
  if (row.finder_user_id !== actor.userId && row.claimant_user_id !== actor.userId && !isStaff) {
    throw new AppError("You do not have permission to view this handover", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  return mapHandoverRow(row, actor);
}

export async function confirmHandover(
  handoverId: string,
  actorUserId: string,
  input?: {
    role?: "FINDER" | "CLAIMANT";
    handoverNotes?: string | null;
    proposedHandoverAt?: string | null;
  },
): Promise<HandoverItem> {
  const pool = getPool();
  const client = await pool.connect();
  const outboxIds: Array<string | null> = [];

  try {
    await client.query("BEGIN");

    const lockRes = await client.query<HandoverLockRow>(
      `SELECT id, claim_id, report_id, finder_user_id, claimant_user_id,
              status, finder_confirmed_at, claimant_confirmed_at
       FROM item_handovers
       WHERE id = $1
       FOR UPDATE`,
      [handoverId],
    );
    const handover = lockRes.rows[0];
    if (!handover) {
      throw new AppError("Handover not found", { statusCode: 404, code: "HANDOVER_NOT_FOUND" });
    }

    const isFinder = handover.finder_user_id === actorUserId;
    const isClaimant = handover.claimant_user_id === actorUserId;
    if (!isFinder && !isClaimant) {
      throw new AppError("Only the finder or claimant can confirm this handover", {
        statusCode: 403,
        code: "FORBIDDEN",
      });
    }

    if (input?.role === "FINDER" && !isFinder) {
      throw new AppError("Only the finder can confirm item handover", {
        statusCode: 403,
        code: "ROLE_MISMATCH",
      });
    }
    if (input?.role === "CLAIMANT" && !isClaimant) {
      throw new AppError("Only the claimant can confirm item receipt", {
        statusCode: 403,
        code: "ROLE_MISMATCH",
      });
    }

    if (handover.status === "DISPUTED" || handover.status === "CANCELLED") {
      throw new AppError(`Cannot confirm a ${handover.status.toLowerCase()} handover`, {
        statusCode: 400,
        code: "INVALID_HANDOVER_STATE",
      });
    }

    const alreadyConfirmedByActor = isFinder
      ? handover.finder_confirmed_at !== null
      : handover.claimant_confirmed_at !== null;

    if (alreadyConfirmedByActor || handover.status === "RESOLVED") {
      await client.query("COMMIT");
      return getHandoverById(handoverId, { userId: actorUserId, role: "USER" });
    }

    const otherUserId = isFinder ? handover.claimant_user_id : handover.finder_user_id;
    const otherAlreadyConfirmed = isFinder
      ? handover.claimant_confirmed_at !== null
      : handover.finder_confirmed_at !== null;

    const reportRes = await client.query<{ title: string }>(
      "SELECT title FROM item_reports WHERE id = $1",
      [handover.report_id],
    );
    const reportTitle = reportRes.rows[0]?.title ?? "Item";

    const nextStatus: HandoverStatus = otherAlreadyConfirmed ? "RESOLVED" : "CONFIRMED";
    const notesValue = input?.handoverNotes ? input.handoverNotes.trim() : null;
    const proposedValue = input?.proposedHandoverAt ? new Date(input.proposedHandoverAt) : null;

    if (isFinder) {
      await client.query(
        `UPDATE item_handovers
         SET finder_confirmed_at = NOW(),
             status = $1::varchar,
             handover_notes = COALESCE($2::text, handover_notes),
             proposed_handover_at = COALESCE($3::timestamptz, proposed_handover_at),
             resolution_outcome = CASE WHEN $1::text = 'RESOLVED' THEN 'COMPLETED' ELSE resolution_outcome END,
             resolved_at = CASE WHEN $1::text = 'RESOLVED' THEN NOW() ELSE resolved_at END
         WHERE id = $4`,
        [nextStatus, notesValue, proposedValue, handoverId],
      );
    } else {
      await client.query(
        `UPDATE item_handovers
         SET claimant_confirmed_at = NOW(),
             status = $1::varchar,
             handover_notes = COALESCE($2::text, handover_notes),
             proposed_handover_at = COALESCE($3::timestamptz, proposed_handover_at),
             resolution_outcome = CASE WHEN $1::text = 'RESOLVED' THEN 'COMPLETED' ELSE resolution_outcome END,
             resolved_at = CASE WHEN $1::text = 'RESOLVED' THEN NOW() ELSE resolved_at END
         WHERE id = $4`,
        [nextStatus, notesValue, proposedValue, handoverId],
      );
    }

    if (nextStatus === "RESOLVED") {
      await client.query("UPDATE item_reports SET status = 'CLOSED' WHERE id = $1", [
        handover.report_id,
      ]);

      for (const recipient of [handover.finder_user_id, handover.claimant_user_id]) {
        const completedNotif = await recordNotificationEvent(client, {
          recipientUserId: recipient,
          type: "HANDOVER_COMPLETED",
          title: "Item Return Completed",
          message: `Both parties confirmed handover for "${reportTitle}". The report is now closed as returned.`,
          dedupeKey: `handover_completed:${handoverId}`,
          relatedReportId: handover.report_id,
          relatedClaimId: handover.claim_id,
          relatedHandoverId: handoverId,
          emailSubject: `LostLoop: Item return completed for "${reportTitle}"`,
          actionPath: `/handovers/${handoverId}`,
          actionLabel: "View Completed Handover",
        });
        outboxIds.push(completedNotif.outboxId);
      }
    } else {
      const partyLabel = isFinder ? "finder" : "claimant";
      const confirmedNotif = await recordNotificationEvent(client, {
        recipientUserId: otherUserId,
        type: "HANDOVER_CONFIRMED",
        title: "Handover Confirmation Recorded",
        message: `The ${partyLabel} confirmed handover for "${reportTitle}". Please confirm on your side to complete the return.`,
        dedupeKey: `handover_confirmed:${handoverId}:${partyLabel}`,
        relatedReportId: handover.report_id,
        relatedClaimId: handover.claim_id,
        relatedHandoverId: handoverId,
        emailSubject: `LostLoop: Your confirmation is needed for "${reportTitle}"`,
        actionPath: `/handovers/${handoverId}`,
        actionLabel: "Confirm Handover",
      });
      outboxIds.push(confirmedNotif.outboxId);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await enqueueNotificationOutboxBatch(outboxIds);
  return getHandoverById(handoverId, { userId: actorUserId, role: "USER" });
}

export async function disputeHandover(
  handoverId: string,
  actorUserId: string,
  reason: string,
): Promise<HandoverItem> {
  const pool = getPool();
  const client = await pool.connect();
  let outboxId: string | null = null;

  try {
    await client.query("BEGIN");

    const lockRes = await client.query<HandoverLockRow>(
      `SELECT id, claim_id, report_id, finder_user_id, claimant_user_id,
              status, finder_confirmed_at, claimant_confirmed_at
       FROM item_handovers
       WHERE id = $1
       FOR UPDATE`,
      [handoverId],
    );
    const handover = lockRes.rows[0];
    if (!handover) {
      throw new AppError("Handover not found", { statusCode: 404, code: "HANDOVER_NOT_FOUND" });
    }

    if (handover.finder_user_id !== actorUserId && handover.claimant_user_id !== actorUserId) {
      throw new AppError("Only handover participants can report a dispute", {
        statusCode: 403,
        code: "FORBIDDEN",
      });
    }

    if (handover.status !== "PENDING_HANDOVER" && handover.status !== "CONFIRMED") {
      throw new AppError(`Cannot dispute a ${handover.status.toLowerCase()} handover`, {
        statusCode: 400,
        code: "INVALID_HANDOVER_STATE",
      });
    }

    await client.query(
      `UPDATE item_handovers
       SET status = 'DISPUTED',
           dispute_reason = $1,
           disputed_by_user_id = $2,
           disputed_at = NOW()
       WHERE id = $3`,
      [reason.trim(), actorUserId, handoverId],
    );

    const otherUserId =
      handover.finder_user_id === actorUserId
        ? handover.claimant_user_id
        : handover.finder_user_id;
    const reportRes = await client.query<{ title: string }>(
      "SELECT title FROM item_reports WHERE id = $1",
      [handover.report_id],
    );
    const reportTitle = reportRes.rows[0]?.title ?? "Item";

    const notif = await recordNotificationEvent(client, {
      recipientUserId: otherUserId,
      type: "HANDOVER_DISPUTED",
      title: "Handover Issue Reported",
      message: `A handover problem was reported for "${reportTitle}". A moderator will review the handover.`,
      dedupeKey: `handover_disputed:${handoverId}`,
      relatedReportId: handover.report_id,
      relatedClaimId: handover.claim_id,
      relatedHandoverId: handoverId,
      emailSubject: `LostLoop: Handover issue reported for "${reportTitle}"`,
      actionPath: `/handovers/${handoverId}`,
      actionLabel: "View Handover Status",
    });
    outboxId = notif.outboxId;

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await enqueueNotificationOutboxBatch([outboxId]);
  return getHandoverById(handoverId, { userId: actorUserId, role: "USER" });
}

export async function cancelHandover(
  handoverId: string,
  actorUserId: string,
): Promise<HandoverItem> {
  const pool = getPool();
  const client = await pool.connect();
  let outboxId: string | null = null;

  try {
    await client.query("BEGIN");

    const lockRes = await client.query<HandoverLockRow>(
      `SELECT id, claim_id, report_id, finder_user_id, claimant_user_id,
              status, finder_confirmed_at, claimant_confirmed_at
       FROM item_handovers
       WHERE id = $1
       FOR UPDATE`,
      [handoverId],
    );
    const handover = lockRes.rows[0];
    if (!handover) {
      throw new AppError("Handover not found", { statusCode: 404, code: "HANDOVER_NOT_FOUND" });
    }

    if (handover.finder_user_id !== actorUserId && handover.claimant_user_id !== actorUserId) {
      throw new AppError("Only handover participants can cancel this handover", {
        statusCode: 403,
        code: "FORBIDDEN",
      });
    }

    if (handover.status !== "PENDING_HANDOVER") {
      throw new AppError(
        "Only pending handovers without confirmations can be cancelled; use dispute if a confirmation was already recorded",
        {
          statusCode: 400,
          code: "INVALID_HANDOVER_STATE",
        },
      );
    }

    await client.query(
      `UPDATE item_handovers
       SET status = 'CANCELLED',
           resolution_outcome = 'CANCELLED',
           resolved_at = NOW()
       WHERE id = $1`,
      [handoverId],
    );

    await client.query(
      `UPDATE item_reports
       SET status = 'OPEN'
       WHERE id = $1 AND status = 'PENDING_RETURN'`,
      [handover.report_id],
    );

    const otherUserId =
      handover.finder_user_id === actorUserId
        ? handover.claimant_user_id
        : handover.finder_user_id;
    const reportRes = await client.query<{ title: string }>(
      "SELECT title FROM item_reports WHERE id = $1",
      [handover.report_id],
    );
    const reportTitle = reportRes.rows[0]?.title ?? "Item";

    const notif = await recordNotificationEvent(client, {
      recipientUserId: otherUserId,
      type: "HANDOVER_CANCELLED",
      title: "Handover Cancelled",
      message: `The pending handover for "${reportTitle}" was cancelled.`,
      dedupeKey: `handover_cancelled:${handoverId}`,
      relatedReportId: handover.report_id,
      relatedClaimId: handover.claim_id,
      relatedHandoverId: handoverId,
      emailSubject: `LostLoop: Handover cancelled for "${reportTitle}"`,
      actionPath: `/handovers/${handoverId}`,
      actionLabel: "View Handover",
    });
    outboxId = notif.outboxId;

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await enqueueNotificationOutboxBatch([outboxId]);
  return getHandoverById(handoverId, { userId: actorUserId, role: "USER" });
}

export async function resolveDisputedHandover(
  handoverId: string,
  moderator: { userId: string; role: UserRole; isDemoStaff?: boolean },
  input: { outcome: HandoverResolutionOutcome; resolutionNotes?: string | null },
): Promise<HandoverItem> {
  if (moderator.role !== "MODERATOR" && moderator.role !== "ADMIN") {
    throw new AppError("Moderator privileges required to resolve disputes", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  const pool = getPool();
  const client = await pool.connect();
  const outboxIds: Array<string | null> = [];

  try {
    await client.query("BEGIN");

    const lockRes = await client.query<HandoverLockRow>(
      `SELECT id, claim_id, report_id, finder_user_id, claimant_user_id,
              status, finder_confirmed_at, claimant_confirmed_at
       FROM item_handovers
       WHERE id = $1
       FOR UPDATE`,
      [handoverId],
    );
    const handover = lockRes.rows[0];
    if (!handover) {
      throw new AppError("Handover not found", { statusCode: 404, code: "HANDOVER_NOT_FOUND" });
    }
    if (!canActAsStaffOnTarget(moderator, handover.finder_user_id, handover.claimant_user_id)) {
      throw demoIsolationError("Demo staff cannot resolve handovers belonging to real users.");
    }

    if (handover.status !== "DISPUTED") {
      throw new AppError("Only DISPUTED handovers can be resolved by a moderator", {
        statusCode: 400,
        code: "INVALID_HANDOVER_STATE",
      });
    }

    const nextStatus: HandoverStatus = input.outcome === "COMPLETED" ? "RESOLVED" : "CANCELLED";
    const notes = input.resolutionNotes ? input.resolutionNotes.trim() : null;

    await client.query(
      `UPDATE item_handovers
       SET status = $1,
           resolved_by_user_id = $2,
           resolution_outcome = $3,
           resolution_notes = $4,
           resolved_at = NOW()
       WHERE id = $5`,
      [nextStatus, moderator.userId, input.outcome, notes, handoverId],
    );

    if (input.outcome === "COMPLETED") {
      await client.query("UPDATE item_reports SET status = 'CLOSED' WHERE id = $1", [
        handover.report_id,
      ]);
    } else {
      await client.query(
        "UPDATE item_reports SET status = 'OPEN' WHERE id = $1 AND status = 'PENDING_RETURN'",
        [handover.report_id],
      );
    }

    const reportRes = await client.query<{ title: string }>(
      "SELECT title FROM item_reports WHERE id = $1",
      [handover.report_id],
    );
    const reportTitle = reportRes.rows[0]?.title ?? "Item";

    for (const recipient of [handover.finder_user_id, handover.claimant_user_id]) {
      const notif = await recordNotificationEvent(client, {
        recipientUserId: recipient,
        type: "HANDOVER_RESOLVED",
        title: "Disputed Handover Resolved",
        message:
          input.outcome === "COMPLETED"
            ? `A moderator resolved the disputed handover for "${reportTitle}" as completed.`
            : `A moderator cancelled the disputed handover for "${reportTitle}".`,
        dedupeKey: `handover_resolved:${handoverId}`,
        relatedReportId: handover.report_id,
        relatedClaimId: handover.claim_id,
        relatedHandoverId: handoverId,
        emailSubject: `LostLoop: Handover dispute resolved for "${reportTitle}"`,
        actionPath: `/handovers/${handoverId}`,
        actionLabel: "View Resolution",
      });
      outboxIds.push(notif.outboxId);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await enqueueNotificationOutboxBatch(outboxIds);
  return getHandoverById(handoverId, moderator);
}
