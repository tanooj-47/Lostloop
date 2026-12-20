import type {
  AdminAnalyticsOverview,
  AlertSeverity,
  ReportCategory,
  ReportStatus,
} from "@lostloop/shared";
import { getPool } from "../../db/pool.js";
import { AppError } from "../../errors/app-error.js";

function validateUtcDateString(value: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`Invalid ${field} date format; expected YYYY-MM-DD`, {
      statusCode: 400,
      code: "INVALID_DATE_FORMAT",
    });
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    throw new AppError(`Invalid calendar date for ${field}: ${value}`, {
      statusCode: 400,
      code: "INVALID_DATE_VALUE",
    });
  }
}

/**
 * Builds an explicit UTC half-open interval filter `[from 00:00:00Z, (to + 1d) 00:00:00Z)`.
 */
function buildUtcHalfOpenFilter(
  col: string,
  from: string | undefined,
  to: string | undefined,
  params: unknown[],
): string {
  const parts: string[] = [];
  if (from) {
    params.push(from);
    parts.push(`${col} >= ($${params.length}::date::timestamp AT TIME ZONE 'UTC')`);
  }
  if (to) {
    params.push(to);
    parts.push(
      `${col} < (($${params.length}::date + INTERVAL '1 day')::timestamp AT TIME ZONE 'UTC')`,
    );
  }
  return parts.length > 0 ? parts.join(" AND ") : "TRUE";
}

export async function getAdminAnalyticsOverview(filters: {
  from?: string;
  to?: string;
}): Promise<AdminAnalyticsOverview> {
  const { from, to } = filters;
  if (from) validateUtcDateString(from, "from");
  if (to) validateUtcDateString(to, "to");
  if (from && to && from > to) {
    throw new AppError("'from' date cannot be after 'to' date", {
      statusCode: 400,
      code: "INVALID_DATE_RANGE",
    });
  }

  const pool = getPool();

  // 1. Users: created_at in range for registrations; genuine last_activity_at for active users; non-expired suspensions
  const userParams: unknown[] = [];
  const userCreatedWhere = buildUtcHalfOpenFilter("created_at", from, to, userParams);
  const usersRes = await pool.query<{
    total_registered: string;
    active_7d: string;
    active_30d: string;
    suspended_count: string;
    currently_eligible: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${userCreatedWhere})::text AS total_registered,
       COUNT(*) FILTER (
         WHERE is_active = TRUE
           AND (is_suspended = FALSE OR (suspended_until IS NOT NULL AND suspended_until <= NOW()))
           AND last_activity_at IS NOT NULL
           AND last_activity_at >= NOW() - INTERVAL '7 days'
       )::text AS active_7d,
       COUNT(*) FILTER (
         WHERE is_active = TRUE
           AND (is_suspended = FALSE OR (suspended_until IS NOT NULL AND suspended_until <= NOW()))
           AND last_activity_at IS NOT NULL
           AND last_activity_at >= NOW() - INTERVAL '30 days'
       )::text AS active_30d,
       COUNT(*) FILTER (
         WHERE is_suspended = TRUE
           AND (suspended_until IS NULL OR suspended_until > NOW())
       )::text AS suspended_count,
       COUNT(*) FILTER (
         WHERE is_active = TRUE
           AND (is_suspended = FALSE OR (suspended_until IS NOT NULL AND suspended_until <= NOW()))
       )::text AS currently_eligible
     FROM users`,
    userParams,
  );
  const uRow = usersRes.rows[0]!;

  // 2. Reports: filtered by created_at UTC half-open interval; public-visible lifecycle counts exclude HIDDEN/REJECTED/REMOVED
  const repParams: unknown[] = [];
  const repCreatedWhere = buildUtcHalfOpenFilter("created_at", from, to, repParams);
  const reportsRes = await pool.query<{
    total_lost: string;
    total_found: string;
    open_count: string;
    pending_return_count: string;
    closed_count: string;
    rejected_count: string;
    moderated_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (
         WHERE deleted_at IS NULL
           AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
           AND report_type = 'LOST'
           AND ${repCreatedWhere}
       )::text AS total_lost,
       COUNT(*) FILTER (
         WHERE deleted_at IS NULL
           AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
           AND report_type = 'FOUND'
           AND ${repCreatedWhere}
       )::text AS total_found,
       COUNT(*) FILTER (
         WHERE deleted_at IS NULL
           AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
           AND status = 'OPEN'
           AND ${repCreatedWhere}
       )::text AS open_count,
       COUNT(*) FILTER (
         WHERE deleted_at IS NULL
           AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
           AND status = 'PENDING_RETURN'
           AND ${repCreatedWhere}
       )::text AS pending_return_count,
       COUNT(*) FILTER (
         WHERE deleted_at IS NULL
           AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
           AND status = 'CLOSED'
           AND ${repCreatedWhere}
       )::text AS closed_count,
       COUNT(*) FILTER (
         WHERE deleted_at IS NULL
           AND moderation_status = 'REJECTED'
           AND ${repCreatedWhere}
       )::text AS rejected_count,
       COUNT(*) FILTER (
         WHERE (moderation_status IN ('HIDDEN', 'REJECTED', 'REMOVED') OR deleted_at IS NOT NULL)
           AND ${repCreatedWhere}
       )::text AS moderated_count
     FROM item_reports`,
    repParams,
  );
  const rRow = reportsRes.rows[0]!;

  const flagParams: unknown[] = [];
  const flagCreatedWhere = buildUtcHalfOpenFilter("created_at", from, to, flagParams);
  const flaggedRes = await pool.query<{ flagged_count: string }>(
    `SELECT COUNT(DISTINCT target_report_id)::text AS flagged_count
     FROM moderation_cases
     WHERE target_report_id IS NOT NULL
       AND source_type IN ('USER_FLAG', 'AUTO_FLAG')
       AND ${flagCreatedWhere}`,
    flagParams,
  );

  // 3. Claims: filtered by submitted_at
  const claimParams: unknown[] = [];
  const claimSubmittedWhere = buildUtcHalfOpenFilter("submitted_at", from, to, claimParams);
  const claimsRes = await pool.query<{
    total_submitted: string;
    pending_count: string;
    approved_count: string;
    rejected_count: string;
    withdrawn_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${claimSubmittedWhere})::text AS total_submitted,
       COUNT(*) FILTER (WHERE status = 'PENDING' AND ${claimSubmittedWhere})::text AS pending_count,
       COUNT(*) FILTER (WHERE status = 'APPROVED' AND ${claimSubmittedWhere})::text AS approved_count,
       COUNT(*) FILTER (WHERE status = 'REJECTED' AND ${claimSubmittedWhere})::text AS rejected_count,
       COUNT(*) FILTER (WHERE status = 'WITHDRAWN' AND ${claimSubmittedWhere})::text AS withdrawn_count
     FROM claims`,
    claimParams,
  );
  const cRow = claimsRes.rows[0]!;

  // 4. Reunifications: resolved attributed to resolved_at; disputed attributed to disputed_at
  const handoverParams: unknown[] = [];
  const handoverResolvedWhere = buildUtcHalfOpenFilter("resolved_at", from, to, handoverParams);
  const handoverDisputedWhere = buildUtcHalfOpenFilter("disputed_at", from, to, handoverParams);
  const handoversRes = await pool.query<{
    resolved_count: string;
    disputed_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (
         WHERE status = 'RESOLVED' AND resolved_at IS NOT NULL AND ${handoverResolvedWhere}
       )::text AS resolved_count,
       COUNT(*) FILTER (
         WHERE status = 'DISPUTED' AND disputed_at IS NOT NULL AND ${handoverDisputedWhere}
       )::text AS disputed_count
     FROM item_handovers`,
    handoverParams,
  );
  const hRow = handoversRes.rows[0]!;

  // 5. Moderation: OPEN/IN_REVIEW are current-state snapshots; RESOLVED/DISMISSED & avgResolutionHours use resolved_at
  const modParams: unknown[] = [];
  const modResolvedWhere = buildUtcHalfOpenFilter("resolved_at", from, to, modParams);
  const modRes = await pool.query<{
    open_count: string;
    in_review_count: string;
    resolved_count: string;
    dismissed_count: string;
    avg_res_hours: string | null;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'OPEN')::text AS open_count,
       COUNT(*) FILTER (WHERE status = 'IN_REVIEW')::text AS in_review_count,
       COUNT(*) FILTER (WHERE status = 'RESOLVED' AND resolved_at IS NOT NULL AND ${modResolvedWhere})::text AS resolved_count,
       COUNT(*) FILTER (WHERE status = 'DISMISSED' AND resolved_at IS NOT NULL AND ${modResolvedWhere})::text AS dismissed_count,
       ROUND(
         AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0)
         FILTER (WHERE status IN ('RESOLVED', 'DISMISSED') AND resolved_at IS NOT NULL AND ${modResolvedWhere}),
         2
       )::text AS avg_res_hours
     FROM moderation_cases`,
    modParams,
  );
  const mRow = modRes.rows[0]!;

  // 6. Suspicious Activity Alerts: current-state open/under_review snapshots + period creation/resolution metrics
  const alertSnapRes = await pool.query<{
    severity: AlertSeverity;
    status: "OPEN" | "UNDER_REVIEW";
    cnt: string;
  }>(
    `SELECT severity, status, COUNT(*)::text AS cnt
     FROM suspicious_activity_alerts
     WHERE status IN ('OPEN', 'UNDER_REVIEW')
     GROUP BY severity, status`,
  );
  const bySeverity: Record<AlertSeverity, number> = {
    LOW: 0,
    MEDIUM: 0,
    HIGH: 0,
    CRITICAL: 0,
  };
  let openAlertsCount = 0;
  let underReviewAlertsCount = 0;
  for (const row of alertSnapRes.rows) {
    const count = Number(row.cnt);
    bySeverity[row.severity] += count;
    if (row.status === "OPEN") openAlertsCount += count;
    else underReviewAlertsCount += count;
  }

  const alertPeriodParams: unknown[] = [];
  const alertCreatedWhere = buildUtcHalfOpenFilter("created_at", from, to, alertPeriodParams);
  const alertResolvedWhere = buildUtcHalfOpenFilter("resolved_at", from, to, alertPeriodParams);
  const alertPeriodRes = await pool.query<{
    created_in_range: string;
    resolved_in_range: string;
    dismissed_in_range: string;
    avg_res_hours: string | null;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${alertCreatedWhere})::text AS created_in_range,
       COUNT(*) FILTER (WHERE status = 'RESOLVED' AND resolved_at IS NOT NULL AND ${alertResolvedWhere})::text AS resolved_in_range,
       COUNT(*) FILTER (WHERE status = 'DISMISSED' AND resolved_at IS NOT NULL AND ${alertResolvedWhere})::text AS dismissed_in_range,
       ROUND(
         AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0)
         FILTER (WHERE status IN ('RESOLVED', 'DISMISSED') AND resolved_at IS NOT NULL AND ${alertResolvedWhere}),
         2
       )::text AS avg_res_hours
     FROM suspicious_activity_alerts`,
    alertPeriodParams,
  );
  const apRow = alertPeriodRes.rows[0]!;

  // 7. Distributions (non-deleted, non-hidden/rejected/removed reports in range)
  const distParams: unknown[] = [];
  const distCreatedWhere = buildUtcHalfOpenFilter("created_at", from, to, distParams);
  const catRes = await pool.query<{ category: ReportCategory; cnt: string }>(
    `SELECT category, COUNT(*)::text AS cnt
     FROM item_reports
     WHERE deleted_at IS NULL
       AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
       AND ${distCreatedWhere}
     GROUP BY category
     ORDER BY COUNT(*) DESC, category ASC`,
    distParams,
  );

  const statusRes = await pool.query<{ status: ReportStatus; cnt: string }>(
    `SELECT status, COUNT(*)::text AS cnt
     FROM item_reports
     WHERE deleted_at IS NULL
       AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
       AND ${distCreatedWhere}
     GROUP BY status`,
    distParams,
  );

  const trendParams: unknown[] = [];
  const trendDateWhere =
    from || to
      ? buildUtcHalfOpenFilter("created_at", from, to, trendParams)
      : "created_at >= NOW() - INTERVAL '30 days'";
  const trendRes = await pool.query<{ day: string; lost: string; found: string }>(
    `SELECT
       TO_CHAR(DATE_TRUNC('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
       COUNT(*) FILTER (WHERE report_type = 'LOST')::text AS lost,
       COUNT(*) FILTER (WHERE report_type = 'FOUND')::text AS found
     FROM item_reports
     WHERE deleted_at IS NULL
       AND moderation_status NOT IN ('HIDDEN', 'REJECTED', 'REMOVED')
       AND ${trendDateWhere}
     GROUP BY 1
     ORDER BY 1 ASC`,
    trendParams,
  );

  // 8. Conversion: reports with matches & matches with submitted claims in period
  const convParams: unknown[] = [];
  const convMatchWhere = buildUtcHalfOpenFilter("created_at", from, to, convParams);
  const convRes = await pool.query<{
    reports_with_matches: string;
    matches_with_claims: string;
  }>(
    `SELECT
       (SELECT COUNT(DISTINCT report_id) FROM (
          SELECT lost_report_id AS report_id FROM report_matches WHERE ${convMatchWhere}
          UNION
          SELECT found_report_id AS report_id FROM report_matches WHERE ${convMatchWhere}
        ) rm)::text AS reports_with_matches,
       (SELECT COUNT(*) FROM report_matches WHERE status IN ('CLAIM_SUBMITTED', 'RESOLVED') AND ${convMatchWhere})::text AS matches_with_claims`,
    convParams,
  );
  const convRow = convRes.rows[0]!;

  return {
    timezone: "UTC",
    dateRange: {
      from: from ?? null,
      to: to ?? null,
      intervalSemantics: "HALF_OPEN_UTC",
    },
    users: {
      totalRegistered: Number(uRow.total_registered),
      activeLast7d: Number(uRow.active_7d),
      activeLast30d: Number(uRow.active_30d),
      suspendedCount: Number(uRow.suspended_count),
      currentlyEligibleCount: Number(uRow.currently_eligible),
    },
    reports: {
      totalLost: Number(rRow.total_lost),
      totalFound: Number(rRow.total_found),
      openCount: Number(rRow.open_count),
      pendingReturnCount: Number(rRow.pending_return_count),
      closedCount: Number(rRow.closed_count),
      rejectedCount: Number(rRow.rejected_count),
      moderatedHiddenOrRemovedCount: Number(rRow.moderated_count),
      flaggedCount: Number(flaggedRes.rows[0]?.flagged_count ?? 0),
    },
    claims: {
      totalSubmitted: Number(cRow.total_submitted),
      pendingCount: Number(cRow.pending_count),
      approvedCount: Number(cRow.approved_count),
      rejectedCount: Number(cRow.rejected_count),
      withdrawnCount: Number(cRow.withdrawn_count),
    },
    reunifications: {
      resolvedHandoversCount: Number(hRow.resolved_count),
      disputedHandoversCount: Number(hRow.disputed_count),
    },
    moderation: {
      openCasesCount: Number(mRow.open_count),
      inReviewCasesCount: Number(mRow.in_review_count),
      resolvedCasesCount: Number(mRow.resolved_count),
      dismissedCasesCount: Number(mRow.dismissed_count),
      avgResolutionHours: mRow.avg_res_hours !== null ? Number(mRow.avg_res_hours) : null,
    },
    alerts: {
      openAlertsCount,
      underReviewAlertsCount,
      createdInRangeCount: Number(apRow.created_in_range),
      resolvedInRangeCount: Number(apRow.resolved_in_range),
      dismissedInRangeCount: Number(apRow.dismissed_in_range),
      avgResolutionHours: apRow.avg_res_hours !== null ? Number(apRow.avg_res_hours) : null,
      bySeverity,
    },
    distributions: {
      byCategory: catRes.rows.map((r) => ({ category: r.category, count: Number(r.cnt) })),
      byStatus: statusRes.rows.map((r) => ({ status: r.status, count: Number(r.cnt) })),
      dailyReportTrends: trendRes.rows.map((r) => ({
        date: r.day,
        lost: Number(r.lost),
        found: Number(r.found),
      })),
    },
    conversion: {
      reportsWithMatchesCount: Number(convRow.reports_with_matches),
      matchesWithClaimsCount: Number(convRow.matches_with_claims),
    },
  };
}
