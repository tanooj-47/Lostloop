import type {
  AlertSeverity,
  SuspiciousActivityAlertItem,
  SuspiciousAlertStatus,
  UserRole,
} from "@lostloop/shared";
import { getPool } from "../../db/pool.js";
import { AppError } from "../../errors/app-error.js";
import { DEMO_USER_IDS, demoIsolationError, isDemoSeedUserId } from "../../utils/demo-isolation.js";
import { recordAdminAuditLog } from "./audit.service.js";

export const DETECTION_RULE_CODES = [
  "DUPLICATE_REPORT_FLOOD",
  "BURST_REPORT_CREATION",
  "EXCESSIVE_REJECTED_CLAIMS",
  "BROAD_MULTI_CATEGORY_CLAIMS",
  "REPEATED_USER_FLAGS",
  "MANIPULATED_OR_MISLEADING_REPORT",
] as const;

export type DetectionRuleCode = (typeof DETECTION_RULE_CODES)[number];

export interface DetectionConfig {
  duplicateReportsMin: number;
  duplicateWindowDays: number;
  duplicateSimilarityThreshold: number;
  burstWindowMinutes: number;
  burstReportsMin: number;
  rejectedClaimsMin: number;
  rejectedClaimsWindowDays: number;
  multiCategoryClaims24hMin: number;
  distinctFlagReportersMin: number;
  flagWindowDays: number;
}

export const DEFAULT_DETECTION_CONFIG: DetectionConfig = {
  duplicateReportsMin: 3,
  duplicateWindowDays: 7,
  duplicateSimilarityThreshold: 0.75,
  burstWindowMinutes: 60,
  burstReportsMin: 5,
  rejectedClaimsMin: 3,
  rejectedClaimsWindowDays: 30,
  multiCategoryClaims24hMin: 3,
  distinctFlagReportersMin: 2,
  flagWindowDays: 14,
};

function tokenizeText(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .split(/\s+/)
      .filter((t) => t.length >= 2),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface AlertCandidate {
  ruleCode: string;
  severity: AlertSeverity;
  dedupeKey: string;
  targetUserId: string | null;
  targetReportId: string | null;
  title: string;
  explanation: string;
  evidence: Record<string, unknown>;
}

const SUSPICIOUS_PHRASES = [
  "wire transfer",
  "western union",
  "send reward first",
  "gift card",
  "crypto fee",
  "whatsapp me",
];

export async function runDetectionRules(options?: {
  ruleCodes?: DetectionRuleCode[];
  targetUserId?: string | null;
  targetReportId?: string | null;
  actor?: { userId: string; role: UserRole };
  configOverrides?: Partial<DetectionConfig>;
}): Promise<{ scannedRules: number; alertsCreated: number }> {
  const cfg: DetectionConfig = { ...DEFAULT_DETECTION_CONFIG, ...options?.configOverrides };
  const activeRules = new Set<DetectionRuleCode>(
    options?.ruleCodes && options.ruleCodes.length > 0 ? options.ruleCodes : DETECTION_RULE_CODES,
  );
  const targetUserId = options?.targetUserId ?? null;
  const targetReportId = options?.targetReportId ?? null;
  const pool = getPool();
  const candidates: AlertCandidate[] = [];

  // Rule 1: Same-owner, same-category duplicate or high-similarity reports within 7 days
  if (activeRules.has("DUPLICATE_REPORT_FLOOD")) {
    const dupParams: unknown[] = [cfg.duplicateWindowDays];
    const userClause = targetUserId
      ? (dupParams.push(targetUserId), `AND user_id = $${dupParams.length}`)
      : "";
    const recentRes = await pool.query<{
      id: string;
      user_id: string;
      category: string;
      title: string;
      description: string;
    }>(
      `SELECT id, user_id, category, title, description
       FROM item_reports
       WHERE deleted_at IS NULL
         AND moderation_status NOT IN ('REJECTED', 'REMOVED')
         AND created_at >= NOW() - ($1::int * INTERVAL '1 day')
         ${userClause}
       ORDER BY created_at DESC`,
      dupParams,
    );

    const byOwnerCategory = new Map<string, Array<(typeof recentRes.rows)[number]>>();
    for (const row of recentRes.rows) {
      const key = `${row.user_id}:${row.category}`;
      const list = byOwnerCategory.get(key) ?? [];
      list.push(row);
      byOwnerCategory.set(key, list);
    }

    for (const [ownerCatKey, items] of byOwnerCategory.entries()) {
      if (items.length < cfg.duplicateReportsMin) continue;
      const visited = new Set<string>();
      for (const anchor of items) {
        if (visited.has(anchor.id)) continue;
        const anchorNormTitle = anchor.title.trim().toLowerCase();
        const anchorTokens = tokenizeText(`${anchor.title} ${anchor.description}`);
        const cluster = [anchor];
        for (const other of items) {
          if (other.id === anchor.id) continue;
          const otherNormTitle = other.title.trim().toLowerCase();
          const exactTitle = anchorNormTitle.length > 0 && anchorNormTitle === otherNormTitle;
          const sim = jaccardSimilarity(
            anchorTokens,
            tokenizeText(`${other.title} ${other.description}`),
          );
          if (exactTitle || (anchorTokens.size >= 2 && sim >= cfg.duplicateSimilarityThreshold)) {
            cluster.push(other);
          }
        }
        if (cluster.length >= cfg.duplicateReportsMin) {
          for (const m of cluster) visited.add(m.id);
          const [ownerId, category] = ownerCatKey.split(":");
          candidates.push({
            ruleCode: "DUPLICATE_REPORT_FLOOD",
            severity: "MEDIUM",
            dedupeKey: `dup:${ownerId}:${category}:${anchorNormTitle.slice(0, 64)}`,
            targetUserId: ownerId!,
            targetReportId: anchor.id,
            title: "Repeated similar reports in same category by same user",
            explanation: `Same account submitted ${cluster.length} matching or high-similarity ${category} reports ("${anchorNormTitle}") within ${cfg.duplicateWindowDays} days (threshold >= ${cfg.duplicateReportsMin}).`,
            evidence: {
              count: cluster.length,
              category,
              normalizedTitle: anchorNormTitle,
              windowDays: cfg.duplicateWindowDays,
              similarityThreshold: cfg.duplicateSimilarityThreshold,
              threshold: cfg.duplicateReportsMin,
            },
          });
        }
      }
    }
  }

  // Rule 2: Excessive report creation burst within short window
  if (activeRules.has("BURST_REPORT_CREATION")) {
    const burstParams: unknown[] = [cfg.burstWindowMinutes, cfg.burstReportsMin];
    const userClause = targetUserId
      ? (burstParams.push(targetUserId), `AND user_id = $${burstParams.length}`)
      : "";
    const burstRes = await pool.query<{
      user_id: string;
      cnt: string;
      latest_report_id: string;
    }>(
      `SELECT user_id, COUNT(*)::text AS cnt,
              (ARRAY_AGG(id ORDER BY created_at DESC))[1] AS latest_report_id
       FROM item_reports
       WHERE deleted_at IS NULL
         AND created_at >= NOW() - ($1::int * INTERVAL '1 minute')
         ${userClause}
       GROUP BY user_id
       HAVING COUNT(*) >= $2`,
      burstParams,
    );
    for (const r of burstRes.rows) {
      const dayBucket = new Date().toISOString().slice(0, 10);
      candidates.push({
        ruleCode: "BURST_REPORT_CREATION",
        severity: "HIGH",
        dedupeKey: `burst:${r.user_id}:${dayBucket}`,
        targetUserId: r.user_id,
        targetReportId: r.latest_report_id,
        title: "Burst report creation detected",
        explanation: `User created ${r.cnt} non-deleted reports within ${cfg.burstWindowMinutes} minutes (threshold >= ${cfg.burstReportsMin}).`,
        evidence: {
          count: Number(r.cnt),
          windowMinutes: cfg.burstWindowMinutes,
          threshold: cfg.burstReportsMin,
        },
      });
    }
  }

  // Rule 3: Repeated manually rejected claims by same claimant within configurable window
  // Excludes PENDING, WITHDRAWN, APPROVED, and auto-closed competing claims.
  if (activeRules.has("EXCESSIVE_REJECTED_CLAIMS")) {
    const rejParams: unknown[] = [cfg.rejectedClaimsWindowDays, cfg.rejectedClaimsMin];
    const userClause = targetUserId
      ? (rejParams.push(targetUserId), `AND claimant_user_id = $${rejParams.length}`)
      : "";
    const rejRes = await pool.query<{
      claimant_user_id: string;
      cnt: string;
    }>(
      `SELECT claimant_user_id, COUNT(*)::text AS cnt
       FROM claims
       WHERE status = 'REJECTED'
         AND reviewed_at IS NOT NULL
         AND reviewed_at >= NOW() - ($1::int * INTERVAL '1 day')
         AND reviewer_notes IS DISTINCT FROM 'Automatically closed because another ownership claim was approved for this item.'
         ${userClause}
       GROUP BY claimant_user_id
       HAVING COUNT(*) >= $2`,
      rejParams,
    );
    for (const r of rejRes.rows) {
      const dayBucket = new Date().toISOString().slice(0, 10);
      candidates.push({
        ruleCode: "EXCESSIVE_REJECTED_CLAIMS",
        severity: "HIGH",
        dedupeKey: `rej_claims:${r.claimant_user_id}:${dayBucket}:${r.cnt}`,
        targetUserId: r.claimant_user_id,
        targetReportId: null,
        title: "Repeated rejected ownership claims",
        explanation: `Account accumulated ${r.cnt} manually rejected ownership claims in the last ${cfg.rejectedClaimsWindowDays} days (threshold >= ${cfg.rejectedClaimsMin}). Requires human review before any restriction.`,
        evidence: {
          rejectedCount: Number(r.cnt),
          windowDays: cfg.rejectedClaimsWindowDays,
          threshold: cfg.rejectedClaimsMin,
        },
      });
    }
  }

  // Rule 4: Broad investigation indicator — claims across multiple categories in 24h without linked lost reports
  if (activeRules.has("BROAD_MULTI_CATEGORY_CLAIMS")) {
    const multiParams: unknown[] = [cfg.multiCategoryClaims24hMin];
    const userClause = targetUserId
      ? (multiParams.push(targetUserId), `AND c.claimant_user_id = $${multiParams.length}`)
      : "";
    const multiCatRes = await pool.query<{
      claimant_user_id: string;
      cat_count: string;
      claim_count: string;
    }>(
      `SELECT c.claimant_user_id,
              COUNT(DISTINCT r.category)::text AS cat_count,
              COUNT(*)::text AS claim_count
       FROM claims c
       INNER JOIN item_reports r ON r.id = c.report_id
       WHERE c.submitted_at >= NOW() - INTERVAL '24 hours'
         AND c.status <> 'WITHDRAWN'
         AND c.linked_lost_report_id IS NULL
         ${userClause}
       GROUP BY c.claimant_user_id
       HAVING COUNT(DISTINCT r.category) >= $1`,
      multiParams,
    );
    for (const r of multiCatRes.rows) {
      const dayBucket = new Date().toISOString().slice(0, 10);
      candidates.push({
        ruleCode: "BROAD_MULTI_CATEGORY_CLAIMS",
        severity: "MEDIUM",
        dedupeKey: `multicat:${r.claimant_user_id}:${dayBucket}`,
        targetUserId: r.claimant_user_id,
        targetReportId: null,
        title: "Broad multi-category claim pattern (24h)",
        explanation: `Investigation indicator: account submitted ${r.claim_count} unlinked claims across ${r.cat_count} distinct item categories within 24 hours (threshold >= ${cfg.multiCategoryClaims24hMin}). Does not by itself prove fraud; human review required.`,
        evidence: {
          distinctCategories: Number(r.cat_count),
          claimsIn24h: Number(r.claim_count),
          threshold: cfg.multiCategoryClaims24hMin,
        },
      });
    }
  }

  // Rule 5: Distinct reporters flagging an account's reports within window (excludes dismissed/withdrawn)
  if (activeRules.has("REPEATED_USER_FLAGS")) {
    const flagParams: unknown[] = [cfg.flagWindowDays, cfg.distinctFlagReportersMin];
    const userClause = targetUserId
      ? (flagParams.push(targetUserId), `AND target_user_id = $${flagParams.length}`)
      : "";
    const flagRes = await pool.query<{
      target_user_id: string;
      target_report_id: string;
      reporter_count: string;
    }>(
      `SELECT target_user_id,
              (ARRAY_AGG(target_report_id ORDER BY created_at DESC))[1] AS target_report_id,
              COUNT(DISTINCT reported_by_user_id)::text AS reporter_count
       FROM moderation_cases
       WHERE source_type = 'USER_FLAG'
         AND target_user_id IS NOT NULL
         AND reported_by_user_id IS NOT NULL
         AND status IN ('OPEN', 'IN_REVIEW')
         AND created_at >= NOW() - ($1::int * INTERVAL '1 day')
         ${userClause}
       GROUP BY target_user_id
       HAVING COUNT(DISTINCT reported_by_user_id) >= $2`,
      flagParams,
    );
    for (const r of flagRes.rows) {
      candidates.push({
        ruleCode: "REPEATED_USER_FLAGS",
        severity: "CRITICAL",
        dedupeKey: `flags:${r.target_user_id}:${r.reporter_count}`,
        targetUserId: r.target_user_id,
        targetReportId: r.target_report_id,
        title: "Account flagged by multiple distinct users",
        explanation: `Reports owned by this account received active flags from ${r.reporter_count} distinct users within ${cfg.flagWindowDays} days (threshold >= ${cfg.distinctFlagReportersMin}).`,
        evidence: {
          distinctReporters: Number(r.reporter_count),
          windowDays: cfg.flagWindowDays,
          threshold: cfg.distinctFlagReportersMin,
        },
      });
    }
  }

  // Rule 6: Deterministic off-platform payment/contact bait phrase indicator
  if (activeRules.has("MANIPULATED_OR_MISLEADING_REPORT")) {
    const baitParams: unknown[] = [];
    const scopeParts: string[] = [];
    if (targetReportId) {
      baitParams.push(targetReportId);
      scopeParts.push(`AND id = $${baitParams.length}`);
    } else if (targetUserId) {
      baitParams.push(targetUserId);
      scopeParts.push(`AND user_id = $${baitParams.length}`);
    }
    const baitRes = await pool.query<{
      id: string;
      user_id: string;
      title: string;
      description: string;
    }>(
      `SELECT id, user_id, title, description
       FROM item_reports
       WHERE deleted_at IS NULL
         AND moderation_status IN ('APPROVED', 'PENDING_REVIEW')
         AND created_at >= NOW() - INTERVAL '30 days'
         ${scopeParts.join(" ")}`,
      baitParams,
    );
    for (const r of baitRes.rows) {
      const combined = `${r.title} ${r.description}`.toLowerCase();
      const matched = SUSPICIOUS_PHRASES.filter((p) => combined.includes(p));
      if (matched.length > 0) {
        candidates.push({
          ruleCode: "MANIPULATED_OR_MISLEADING_REPORT",
          severity: "LOW",
          dedupeKey: `bait:${r.id}`,
          targetUserId: r.user_id,
          targetReportId: r.id,
          title: "Off-platform payment or contact bait phrase detected",
          explanation: `Deterministic text indicator matched phrase(s): ${matched.join(", ")}. Surfaced for human review only.`,
          evidence: { matchedPhrases: matched },
        });
      }
    }
  }

  let alertsCreated = 0;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const c of candidates) {
      const ins = await client.query<{ id: string }>(
        `INSERT INTO suspicious_activity_alerts (
           rule_code, severity, status, dedupe_key,
           target_user_id, target_report_id, title, explanation, evidence
         )
         VALUES ($1, $2, 'OPEN', $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (dedupe_key) DO NOTHING
         RETURNING id`,
        [
          c.ruleCode,
          c.severity,
          c.dedupeKey,
          c.targetUserId,
          c.targetReportId,
          c.title,
          c.explanation,
          JSON.stringify(c.evidence),
        ],
      );
      if (ins.rows[0]?.id) {
        alertsCreated += 1;
        if (c.severity === "HIGH" || c.severity === "CRITICAL") {
          await client.query(
            `INSERT INTO moderation_cases (
               source_type, status, priority, target_report_id, target_user_id,
               reason, details
             )
             VALUES ('SUSPICIOUS_ACTIVITY', 'OPEN', $1, $2, $3, $4, $5::jsonb)`,
            [
              c.severity,
              c.targetReportId,
              c.targetUserId,
              `${c.ruleCode}: ${c.title}`,
              JSON.stringify({ alertId: ins.rows[0].id, ...c.evidence }),
            ],
          );
        }
      }
    }

    if (options?.actor) {
      await recordAdminAuditLog(client, {
        actorUserId: options.actor.userId,
        actorRole: options.actor.role,
        action: "SUSPICIOUS_ACTIVITY_SCAN",
        targetType: "SUSPICIOUS_ALERT",
        targetId: options.actor.userId,
        reason: `Manual suspicious activity scan (${alertsCreated} new alerts)`,
        metadata: { scannedRules: activeRules.size, alertsCreated },
      });
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return { scannedRules: activeRules.size, alertsCreated };
}

export async function runSuspiciousActivityScan(
  actor?: { userId: string; role: UserRole },
  configOverrides?: Partial<DetectionConfig>,
): Promise<{ scannedRules: number; alertsCreated: number }> {
  return runDetectionRules({ actor, configOverrides });
}

export async function listSuspiciousAlerts(filters: {
  status?: SuspiciousAlertStatus;
  severity?: AlertSeverity;
  ruleCode?: string;
  targetUserId?: string;
  isDemoStaff?: boolean;
  page: number;
  limit: number;
}): Promise<{
  items: SuspiciousActivityAlertItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const pool = getPool();
  const conditions: string[] = ["TRUE"];
  const params: unknown[] = [];

  if (filters.isDemoStaff) {
    params.push(DEMO_USER_IDS);
    conditions.push(`a.target_user_id = ANY($${params.length}::uuid[])`);
  }

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`a.status = $${params.length}`);
  }
  if (filters.severity) {
    params.push(filters.severity);
    conditions.push(`a.severity = $${params.length}`);
  }
  if (filters.ruleCode) {
    params.push(filters.ruleCode);
    conditions.push(`a.rule_code = $${params.length}`);
  }
  if (filters.targetUserId) {
    params.push(filters.targetUserId);
    conditions.push(`a.target_user_id = $${params.length}`);
  }

  const whereClause = conditions.join(" AND ");
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM suspicious_activity_alerts a WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<{
    id: string;
    rule_code: string;
    severity: AlertSeverity;
    status: SuspiciousAlertStatus;
    target_user_id: string | null;
    target_user_email: string | null;
    target_report_id: string | null;
    target_report_title: string | null;
    title: string;
    explanation: string;
    evidence: Record<string, unknown>;
    investigation_notes: string | null;
    reviewed_by_user_id: string | null;
    reviewed_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT a.id, a.rule_code, a.severity, a.status,
            a.target_user_id, u.email AS target_user_email,
            a.target_report_id, r.title AS target_report_title,
            a.title, a.explanation, a.evidence,
            a.investigation_notes, a.reviewed_by_user_id, a.reviewed_at,
            a.created_at, a.updated_at
     FROM suspicious_activity_alerts a
     LEFT JOIN users u ON u.id = a.target_user_id
     LEFT JOIN item_reports r ON r.id = a.target_report_id
     WHERE ${whereClause}
     ORDER BY
       CASE a.status WHEN 'OPEN' THEN 0 WHEN 'UNDER_REVIEW' THEN 1 ELSE 2 END ASC,
       CASE a.severity WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END ASC,
       a.created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      ruleCode: r.rule_code,
      severity: r.severity,
      status: r.status,
      targetUserId: r.target_user_id,
      targetUserEmail: r.target_user_email,
      targetReportId: r.target_report_id,
      targetReportTitle: r.target_report_title,
      title: r.title,
      explanation: r.explanation,
      evidence: r.evidence ?? {},
      investigationNotes: r.investigation_notes,
      reviewedByUserId: r.reviewed_by_user_id,
      reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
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

export async function getSuspiciousAlertById(
  alertId: string,
  actor?: { isDemoStaff?: boolean },
): Promise<SuspiciousActivityAlertItem> {
  const res = await getPool().query<{
    id: string;
    rule_code: string;
    severity: AlertSeverity;
    status: SuspiciousAlertStatus;
    target_user_id: string | null;
    target_user_email: string | null;
    target_report_id: string | null;
    target_report_title: string | null;
    title: string;
    explanation: string;
    evidence: Record<string, unknown>;
    investigation_notes: string | null;
    reviewed_by_user_id: string | null;
    reviewed_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT a.id, a.rule_code, a.severity, a.status,
            a.target_user_id, u.email AS target_user_email,
            a.target_report_id, r.title AS target_report_title,
            a.title, a.explanation, a.evidence,
            a.investigation_notes, a.reviewed_by_user_id, a.reviewed_at,
            a.created_at, a.updated_at
     FROM suspicious_activity_alerts a
     LEFT JOIN users u ON u.id = a.target_user_id
     LEFT JOIN item_reports r ON r.id = a.target_report_id
     WHERE a.id = $1`,
    [alertId],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError("Suspicious activity alert not found", {
      statusCode: 404,
      code: "ALERT_NOT_FOUND",
    });
  }
  if (actor?.isDemoStaff && !isDemoSeedUserId(r.target_user_id)) {
    throw demoIsolationError("Demo staff cannot inspect suspicious activity alerts for real users.");
  }
  return {
    id: r.id,
    ruleCode: r.rule_code,
    severity: r.severity,
    status: r.status,
    targetUserId: r.target_user_id,
    targetUserEmail: r.target_user_email,
    targetReportId: r.target_report_id,
    targetReportTitle: r.target_report_title,
    title: r.title,
    explanation: r.explanation,
    evidence: r.evidence ?? {},
    investigationNotes: r.investigation_notes,
    reviewedByUserId: r.reviewed_by_user_id,
    reviewedAt: r.reviewed_at ? r.reviewed_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function updateSuspiciousAlert(
  alertId: string,
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean },
  input: { status: "UNDER_REVIEW" | "RESOLVED" | "DISMISSED"; notes: string },
): Promise<SuspiciousActivityAlertItem> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query<{ status: SuspiciousAlertStatus; target_user_id: string | null }>(
      `SELECT status, target_user_id FROM suspicious_activity_alerts WHERE id = $1 FOR UPDATE`,
      [alertId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new AppError("Suspicious activity alert not found", {
        statusCode: 404,
        code: "ALERT_NOT_FOUND",
      });
    }
    if (actor.isDemoStaff && !isDemoSeedUserId(row.target_user_id)) {
      throw demoIsolationError("Demo staff cannot update suspicious activity alerts for real users.");
    }
    if (row.status === "RESOLVED" || row.status === "DISMISSED") {
      throw new AppError(`Alert is already ${row.status}`, {
        statusCode: 409,
        code: "INVALID_STATE_TRANSITION",
      });
    }
    if (row.status === "UNDER_REVIEW" && input.status === "UNDER_REVIEW") {
      throw new AppError("Alert is already UNDER_REVIEW", {
        statusCode: 409,
        code: "INVALID_STATE_TRANSITION",
      });
    }

    await client.query(
      `UPDATE suspicious_activity_alerts
       SET status = $1,
           investigation_notes = $2,
           reviewed_by_user_id = $3,
           reviewed_at = NOW(),
           resolved_at = CASE WHEN $1::text IN ('RESOLVED', 'DISMISSED') THEN NOW() ELSE resolved_at END
       WHERE id = $4`,
      [input.status, input.notes, actor.userId, alertId],
    );

    await recordAdminAuditLog(client, {
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: `ALERT_${input.status}`,
      targetType: "SUSPICIOUS_ALERT",
      targetId: alertId,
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

  return getSuspiciousAlertById(alertId);
}
