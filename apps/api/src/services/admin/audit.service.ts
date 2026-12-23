import type { Pool, PoolClient } from "pg";
import type { AdminAuditLogItem, UserRole } from "@lostloop/shared";
import { getPool } from "../../db/pool.js";
import { DEMO_USER_IDS } from "../../utils/demo-isolation.js";

export type AuditTargetType =
  | "REPORT"
  | "USER"
  | "MODERATION_CASE"
  | "SUSPICIOUS_ALERT";

export async function recordAdminAuditLog(
  db: Pool | PoolClient,
  input: {
    actorUserId: string;
    actorRole: UserRole;
    action: string;
    targetType: AuditTargetType;
    targetId: string;
    reason: string;
    metadata?: Record<string, unknown>;
  },
): Promise<string> {
  const res = await db.query<{ id: string }>(
    `INSERT INTO admin_audit_logs (
       actor_user_id, actor_role, action, target_type, target_id, reason, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING id`,
    [
      input.actorUserId,
      input.actorRole,
      input.action,
      input.targetType,
      input.targetId,
      input.reason,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  return res.rows[0]!.id;
}

export async function listAdminAuditLogs(filters: {
  targetType?: AuditTargetType;
  action?: string;
  actorUserId?: string;
  isDemoStaff?: boolean;
  page: number;
  limit: number;
}): Promise<{
  items: AdminAuditLogItem[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  const pool = getPool();
  const conditions: string[] = ["TRUE"];
  const params: unknown[] = [];

  if (filters.isDemoStaff) {
    params.push(DEMO_USER_IDS);
    conditions.push(`l.actor_user_id = ANY($${params.length}::uuid[])`);
  }

  if (filters.targetType) {
    params.push(filters.targetType);
    conditions.push(`l.target_type = $${params.length}`);
  }
  if (filters.action) {
    params.push(`%${filters.action}%`);
    conditions.push(`l.action ILIKE $${params.length}`);
  }
  if (filters.actorUserId) {
    params.push(filters.actorUserId);
    conditions.push(`l.actor_user_id = $${params.length}`);
  }

  const whereClause = conditions.join(" AND ");
  const offset = (filters.page - 1) * filters.limit;

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM admin_audit_logs l WHERE ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const listParams = [...params, filters.limit, offset];
  const rowsRes = await pool.query<{
    id: string;
    actor_user_id: string;
    actor_email: string;
    actor_role: UserRole;
    action: string;
    target_type: AuditTargetType;
    target_id: string;
    reason: string;
    metadata: Record<string, unknown>;
    created_at: Date;
  }>(
    `SELECT l.id, l.actor_user_id, u.email AS actor_email, l.actor_role,
            l.action, l.target_type, l.target_id, l.reason, l.metadata, l.created_at
     FROM admin_audit_logs l
     INNER JOIN users u ON u.id = l.actor_user_id
     WHERE ${whereClause}
     ORDER BY l.created_at DESC
     LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
    listParams,
  );

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      actorEmail: r.actor_email,
      actorRole: r.actor_role,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      reason: r.reason,
      metadata: r.metadata ?? {},
      createdAt: r.created_at.toISOString(),
    })),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(Math.ceil(total / filters.limit), 1),
    },
  };
}
