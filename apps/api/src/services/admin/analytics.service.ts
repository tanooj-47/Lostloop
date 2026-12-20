import type {
  AdminAnalyticsOverview,
  AlertSeverity,
  ReportCategory,
  ReportStatus,
} from "@lostloop/shared";
import { getPool } from "../../db/pool.js";

function buildDateFilter(
  col: string,
  from: string | undefined,
  to: string | undefined,
  params: unknown[],
): string {
  const parts: string[] = [];
  if (from) {
    params.push(from);
    parts.push(`${col} >= $${params.length}::date`);
  }
  if (to) {
    params.push(to);
    parts.push(`${col} < ($${params.length}::date + INTERVAL '1 day')`);
  }
  return parts.length > 0 ? parts.join(" AND ") : "TRUE";
}

export async function getAdminAnalyticsOverview(filters: {
  from?: string;
  to?: string;
}): Promise<AdminAnalyticsOverview> {
  const pool = getPool();
  const { from, to } = filters;

  const userParams: unknown[] = [];
  const userDateWhere = buildDateFilter("created_at", from, to, userParams);
  const usersRes = await pool.query<{
    total_registered: string;
    active_7d: string;
    active_30d: string;
    suspended_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${userDateWhere})::text AS total_registered,
       COUNT(*) FILTER (WHERE is_active = TRUE AND COALESCE(last_login_at, created_at) >= NOW() - INTERVAL '7 days')::text AS active_7d,
       COUNT(*) FILTER (WHERE is_active = TRUE AND COALESCE(last_login_at, created_at) >= NOW() - INTERVAL '30 days')::text AS active_30d,
       COUNT(*) FILTER (WHERE is_active = FALSE OR (suspended_until IS NOT NULL AND suspended_until > NOW()))::text AS suspended_count
     FROM users`,
    userParams,
  );
  const uRow = usersRes.rows[0]!;

  const repParams: unknown[] = [];
  const repDateWhere = buildDateFilter("created_at", from, to, repParams);
  const reportsRes = await pool.query<{
    total_lost: string;
    total_found: string;
    open_count: string;
    pending_return_count: string;
    closed_count: string;
    moderated_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE deleted_at IS NULL AND report_type = 'LOST' AND ${repDateWhere})::text AS total_lost,
       COUNT(*) FILTER (WHERE deleted_at IS NULL AND report_type = 'FOUND' AND ${repDateWhere})::text AS total_found,
       COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'OPEN' AND ${repDateWhere})::text AS open_count,
       COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'PENDING_RETURN' AND ${repDateWhere})::text AS pending_return_count,
       COUNT(*) FILTER (WHERE deleted_at IS NULL AND status = 'CLOSED' AND ${repDateWhere})::text AS closed_count,
       COUNT(*) FILTER (WHERE (moderation_status IN ('HIDDEN', 'REJECTED', 'REMOVED') OR deleted_at IS NOT NULL) AND ${repDateWhere})::text AS moderated_count
     FROM item_reports`,
    repParams,
  );
  const rRow = reportsRes.rows[0]!;

  const flaggedRes = await pool.query<{ flagged_count: string }>(
    `SELECT COUNT(DISTINCT target_report_id)::text AS flagged_count
     FROM moderation_cases
     WHERE target_report_id IS NOT NULL AND source_type IN ('USER_FLAG', 'AUTO_FLAG')`,
  );

  const claimParams: unknown[] = [];
  const claimDateWhere = buildDateFilter("submitted_at", from, to, claimParams);
  const claimsRes = await pool.query<{
    total_submitted: string;
    pending_count: string;
    approved_count: string;
    rejected_count: string;
    withdrawn_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE ${claimDateWhere})::text AS total_submitted,
       COUNT(*) FILTER (WHERE status = 'PENDING' AND ${claimDateWhere})::text AS pending_count,
       COUNT(*) FILTER (WHERE status = 'APPROVED' AND ${claimDateWhere})::text AS approved_count,
       COUNT(*) FILTER (WHERE status = 'REJECTED' AND ${claimDateWhere})::text AS rejected_count,
       COUNT(*) FILTER (WHERE status = 'WITHDRAWN' AND ${claimDateWhere})::text AS withdrawn_count
     FROM claims`,
    claimParams,
  );
  const cRow = claimsRes.rows[0]!;

  const handoverParams: unknown[] = [];
  const handoverDateWhere = buildDateFilter("created_at", from, to, handoverParams);
  const handoversRes = await pool.query<{
    resolved_count: string;
    disputed_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'RESOLVED' AND ${handoverDateWhere})::text AS resolved_count,
       COUNT(*) FILTER (WHERE status = 'DISPUTED' AND ${handoverDateWhere})::text AS disputed_count
     FROM item_handovers`,
    handoverParams,
  );
  const hRow = handoversRes.rows[0]!;

  const modRes = await pool.query<{
    open_count: string;
    in_review_count: string;
    resolved_count: string;
    avg_res_hours: string | null;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'OPEN')::text AS open_count,
       COUNT(*) FILTER (WHERE status = 'IN_REVIEW')::text AS in_review_count,
       COUNT(*) FILTER (WHERE status = 'RESOLVED')::text AS resolved_count,
       ROUND(AVG(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 3600.0) FILTER (WHERE resolved_at IS NOT NULL), 2)::text AS avg_res_hours
     FROM moderation_cases`,
  );
  const mRow = modRes.rows[0]!;

  const alertRes = await pool.query<{
    severity: AlertSeverity;
    cnt: string;
  }>(
    `SELECT severity, COUNT(*)::text AS cnt
     FROM suspicious_activity_alerts
     WHERE status IN ('OPEN', 'UNDER_REVIEW')
     GROUP BY severity`,
  );
  const bySeverity: Record<AlertSeverity, number> = {
    LOW: 0,
    MEDIUM: 0,
    HIGH: 0,
    CRITICAL: 0,
  };
  let openAlertsCount = 0;
  for (const row of alertRes.rows) {
    const count = Number(row.cnt);
    bySeverity[row.severity] = count;
    openAlertsCount += count;
  }

  const catParams: unknown[] = [];
  const catDateWhere = buildDateFilter("created_at", from, to, catParams);
  const catRes = await pool.query<{ category: ReportCategory; cnt: string }>(
    `SELECT category, COUNT(*)::text AS cnt
     FROM item_reports
     WHERE deleted_at IS NULL AND ${catDateWhere}
     GROUP BY category
     ORDER BY COUNT(*) DESC, category ASC`,
    catParams,
  );

  const statusParams: unknown[] = [];
  const statusDateWhere = buildDateFilter("created_at", from, to, statusParams);
  const statusRes = await pool.query<{ status: ReportStatus; cnt: string }>(
    `SELECT status, COUNT(*)::text AS cnt
     FROM item_reports
     WHERE deleted_at IS NULL AND ${statusDateWhere}
     GROUP BY status`,
    statusParams,
  );

  const trendParams: unknown[] = [];
  const trendDateWhere =
    from || to
      ? buildDateFilter("created_at", from, to, trendParams)
      : "created_at >= NOW() - INTERVAL '30 days'";
  const trendRes = await pool.query<{ day: string; lost: string; found: string }>(
    `SELECT
       TO_CHAR(DATE_TRUNC('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
       COUNT(*) FILTER (WHERE report_type = 'LOST')::text AS lost,
       COUNT(*) FILTER (WHERE report_type = 'FOUND')::text AS found
     FROM item_reports
     WHERE deleted_at IS NULL AND ${trendDateWhere}
     GROUP BY 1
     ORDER BY 1 ASC`,
    trendParams,
  );

  const convRes = await pool.query<{
    reports_with_matches: string;
    matches_with_claims: string;
  }>(
    `SELECT
       (SELECT COUNT(DISTINCT report_id) FROM (
          SELECT lost_report_id AS report_id FROM report_matches
          UNION
          SELECT found_report_id AS report_id FROM report_matches
        ) rm)::text AS reports_with_matches,
       (SELECT COUNT(*) FROM report_matches WHERE status IN ('CLAIM_SUBMITTED', 'RESOLVED'))::text AS matches_with_claims`,
  );
  const convRow = convRes.rows[0]!;

  return {
    dateRange: { from: from ?? null, to: to ?? null },
    users: {
      totalRegistered: Number(uRow.total_registered),
      activeLast7d: Number(uRow.active_7d),
      activeLast30d: Number(uRow.active_30d),
      suspendedCount: Number(uRow.suspended_count),
    },
    reports: {
      totalLost: Number(rRow.total_lost),
      totalFound: Number(rRow.total_found),
      openCount: Number(rRow.open_count),
      pendingReturnCount: Number(rRow.pending_return_count),
      closedCount: Number(rRow.closed_count),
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
      avgResolutionHours: mRow.avg_res_hours !== null ? Number(mRow.avg_res_hours) : null,
    },
    alerts: {
      openAlertsCount,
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
