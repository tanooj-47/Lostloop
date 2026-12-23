import type {
  NotificationItem,
  NotificationPreferences,
  NotificationType,
  PaginatedNotifications,
} from "@lostloop/shared";
import type { Pool, PoolClient } from "pg";
import { logger } from "../../config/logger.js";
import { getPool } from "../../db/pool.js";
import { AppError } from "../../errors/app-error.js";
import { EmailDeferredError } from "../email/deferred-email-provider.js";
import { getEmailProvider } from "../email/index.js";
import { buildNotificationEmail } from "../email/templates.js";

type Queryable = Pool | PoolClient;

interface NotificationRow {
  id: string;
  recipient_user_id: string;
  type: NotificationType;
  title: string;
  message: string;
  related_report_id: string | null;
  related_claim_id: string | null;
  related_match_id: string | null;
  related_handover_id: string | null;
  read_at: Date | null;
  created_at: Date;
}

interface PreferencesRow {
  user_id: string;
  in_app_enabled: boolean;
  email_enabled: boolean;
  match_email_enabled: boolean;
  claim_email_enabled: boolean;
  updated_at: Date;
}

interface OutboxRow {
  id: string;
  notification_id: string | null;
  recipient_user_id: string;
  event_type: NotificationType;
  dedupe_key: string;
  payload: {
    subject?: string;
    title?: string;
    message?: string;
    actionPath?: string;
    actionLabel?: string;
  };
  status: "PENDING" | "DISPATCHED" | "SKIPPED" | "FAILED";
  attempts: number;
}

export interface RecordNotificationInput {
  recipientUserId: string;
  type: NotificationType;
  title: string;
  message: string;
  dedupeKey: string;
  relatedReportId?: string | null;
  relatedClaimId?: string | null;
  relatedMatchId?: string | null;
  relatedHandoverId?: string | null;
  emailSubject: string;
  actionPath: string;
  actionLabel: string;
}

function mapNotificationRow(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    relatedReportId: row.related_report_id,
    relatedClaimId: row.related_claim_id,
    relatedMatchId: row.related_match_id,
    relatedHandoverId: row.related_handover_id,
    readAt: row.read_at ? row.read_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

function mapPreferencesRow(row?: PreferencesRow): NotificationPreferences {
  if (!row) {
    return {
      inAppEnabled: true,
      emailEnabled: true,
      matchEmailEnabled: true,
      claimEmailEnabled: true,
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    inAppEnabled: row.in_app_enabled,
    emailEnabled: row.email_enabled,
    matchEmailEnabled: row.match_email_enabled,
    claimEmailEnabled: row.claim_email_enabled,
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function recordNotificationEvent(
  db: Queryable,
  input: RecordNotificationInput,
): Promise<{ notificationId: string | null; outboxId: string | null }> {
  const prefRes = await db.query<PreferencesRow>(
    `SELECT user_id, in_app_enabled, email_enabled, match_email_enabled, claim_email_enabled, updated_at
     FROM notification_preferences
     WHERE user_id = $1`,
    [input.recipientUserId],
  );
  const prefs = mapPreferencesRow(prefRes.rows[0]);

  let notificationId: string | null = null;
  if (prefs.inAppEnabled) {
    const notifRes = await db.query<{ id: string }>(
      `INSERT INTO notifications (
         recipient_user_id, type, title, message,
         related_report_id, related_claim_id, related_match_id, related_handover_id, dedupe_key
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        input.recipientUserId,
        input.type,
        input.title,
        input.message,
        input.relatedReportId ?? null,
        input.relatedClaimId ?? null,
        input.relatedMatchId ?? null,
        input.relatedHandoverId ?? null,
        input.dedupeKey,
      ],
    );
    notificationId = notifRes.rows[0]?.id ?? null;
  }

  const outboxDedupeKey = `${input.recipientUserId}:${input.dedupeKey}`;
  const outboxRes = await db.query<{ id: string }>(
    `INSERT INTO notification_outbox (
       notification_id, recipient_user_id, event_type, dedupe_key, payload
     )
     VALUES ($1, $2, $3, $4, $5::jsonb)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [
      notificationId,
      input.recipientUserId,
      input.type,
      outboxDedupeKey,
      JSON.stringify({
        subject: input.emailSubject,
        title: input.title,
        message: input.message,
        actionPath:
          input.actionPath.startsWith("/") && !input.actionPath.startsWith("//")
            ? input.actionPath
            : "/",
        actionLabel: input.actionLabel,
      }),
    ],
  );

  return {
    notificationId,
    outboxId: outboxRes.rows[0]?.id ?? null,
  };
}

export async function listUserNotifications(
  userId: string,
  options: { unreadOnly?: boolean; page: number; limit: number },
): Promise<PaginatedNotifications> {
  const pool = getPool();
  const offset = (options.page - 1) * options.limit;
  const unreadFilter = options.unreadOnly ? "AND read_at IS NULL" : "";

  const [countRes, unreadRes, rowsRes] = await Promise.all([
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM notifications
       WHERE recipient_user_id = $1 ${unreadFilter}`,
      [userId],
    ),
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
       FROM notifications
       WHERE recipient_user_id = $1 AND read_at IS NULL`,
      [userId],
    ),
    pool.query<NotificationRow>(
      `SELECT id, recipient_user_id, type, title, message,
              related_report_id, related_claim_id, related_match_id, related_handover_id,
              read_at, created_at
       FROM notifications
       WHERE recipient_user_id = $1 ${unreadFilter}
       ORDER BY created_at DESC, id DESC
       LIMIT $2 OFFSET $3`,
      [userId, options.limit, offset],
    ),
  ]);

  const total = Number(countRes.rows[0]?.total ?? 0);
  const unreadCount = Number(unreadRes.rows[0]?.total ?? 0);

  return {
    items: rowsRes.rows.map(mapNotificationRow),
    unreadCount,
    pagination: {
      page: options.page,
      limit: options.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    },
  };
}

export async function getUnreadNotificationCount(userId: string): Promise<number> {
  const pool = getPool();
  const res = await pool.query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM notifications
     WHERE recipient_user_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return Number(res.rows[0]?.total ?? 0);
}

export async function markNotificationRead(
  notificationId: string,
  userId: string,
): Promise<NotificationItem> {
  const pool = getPool();
  const existing = await pool.query<NotificationRow>(
    `SELECT id, recipient_user_id, type, title, message,
            related_report_id, related_claim_id, related_match_id, related_handover_id,
            read_at, created_at
     FROM notifications
     WHERE id = $1`,
    [notificationId],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new AppError("Notification not found", {
      statusCode: 404,
      code: "NOTIFICATION_NOT_FOUND",
    });
  }
  if (row.recipient_user_id !== userId) {
    throw new AppError("You do not have permission to access this notification", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  if (row.read_at) {
    return mapNotificationRow(row);
  }

  const updated = await pool.query<NotificationRow>(
    `UPDATE notifications
     SET read_at = NOW()
     WHERE id = $1 AND recipient_user_id = $2
     RETURNING id, recipient_user_id, type, title, message,
               related_report_id, related_claim_id, related_match_id, related_handover_id,
               read_at, created_at`,
    [notificationId, userId],
  );
  return mapNotificationRow(updated.rows[0]!);
}

export async function markAllNotificationsRead(userId: string): Promise<{ updatedCount: number }> {
  const pool = getPool();
  const res = await pool.query(
    `UPDATE notifications
     SET read_at = NOW()
     WHERE recipient_user_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return { updatedCount: res.rowCount ?? 0 };
}

export async function deleteNotification(notificationId: string, userId: string): Promise<void> {
  const pool = getPool();
  const existing = await pool.query<{ id: string; recipient_user_id: string }>(
    `SELECT id, recipient_user_id FROM notifications WHERE id = $1`,
    [notificationId],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new AppError("Notification not found", {
      statusCode: 404,
      code: "NOTIFICATION_NOT_FOUND",
    });
  }
  if (row.recipient_user_id !== userId) {
    throw new AppError("You do not have permission to delete this notification", {
      statusCode: 403,
      code: "FORBIDDEN",
    });
  }

  await pool.query(`DELETE FROM notifications WHERE id = $1 AND recipient_user_id = $2`, [
    notificationId,
    userId,
  ]);
}

export async function getNotificationPreferences(userId: string): Promise<NotificationPreferences> {
  const pool = getPool();
  const res = await pool.query<PreferencesRow>(
    `INSERT INTO notification_preferences (user_id)
     VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
     RETURNING user_id, in_app_enabled, email_enabled, match_email_enabled, claim_email_enabled, updated_at`,
    [userId],
  );
  return mapPreferencesRow(res.rows[0]);
}

export async function updateNotificationPreferences(
  userId: string,
  input: Partial<{
    inAppEnabled: boolean;
    emailEnabled: boolean;
    matchEmailEnabled: boolean;
    claimEmailEnabled: boolean;
  }>,
): Promise<NotificationPreferences> {
  const pool = getPool();
  const current = await getNotificationPreferences(userId);
  const res = await pool.query<PreferencesRow>(
    `INSERT INTO notification_preferences (
       user_id, in_app_enabled, email_enabled, match_email_enabled, claim_email_enabled
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id) DO UPDATE SET
       in_app_enabled = EXCLUDED.in_app_enabled,
       email_enabled = EXCLUDED.email_enabled,
       match_email_enabled = EXCLUDED.match_email_enabled,
       claim_email_enabled = EXCLUDED.claim_email_enabled
     RETURNING user_id, in_app_enabled, email_enabled, match_email_enabled, claim_email_enabled, updated_at`,
    [
      userId,
      input.inAppEnabled ?? current.inAppEnabled,
      input.emailEnabled ?? current.emailEnabled,
      input.matchEmailEnabled ?? current.matchEmailEnabled,
      input.claimEmailEnabled ?? current.claimEmailEnabled,
    ],
  );
  return mapPreferencesRow(res.rows[0]);
}

function isEmailEnabledForEvent(prefs: NotificationPreferences, eventType: NotificationType): boolean {
  if (!prefs.emailEnabled) {
    return false;
  }
  if (eventType === "NEW_POTENTIAL_MATCH" || eventType === "MATCH_RESOLVED") {
    return prefs.matchEmailEnabled;
  }
  return prefs.claimEmailEnabled;
}

export async function processOutboxEvent(
  outboxId: string,
  options?: { maxAttempts?: number },
): Promise<"DISPATCHED" | "SKIPPED" | "DEFERRED" | "ALREADY_PROCESSED" | "NOT_FOUND"> {
  const pool = getPool();
  const client = await pool.connect();
  const maxAttempts = options?.maxAttempts ?? 4;

  try {
    await client.query("BEGIN");

    const outboxRes = await client.query<OutboxRow>(
      `SELECT id, notification_id, recipient_user_id, event_type, dedupe_key, payload, status, attempts
       FROM notification_outbox
       WHERE id = $1
       FOR UPDATE SKIP LOCKED`,
      [outboxId],
    );
    const event = outboxRes.rows[0];
    if (!event) {
      await client.query("COMMIT");
      return "NOT_FOUND";
    }
    if (event.status === "DISPATCHED" || event.status === "SKIPPED") {
      await client.query("COMMIT");
      return "ALREADY_PROCESSED";
    }

    const [userRes, prefRes] = await Promise.all([
      client.query<{ email: string; full_name: string; is_active: boolean }>(
        `SELECT email, full_name, is_active FROM users WHERE id = $1`,
        [event.recipient_user_id],
      ),
      client.query<PreferencesRow>(
        `SELECT user_id, in_app_enabled, email_enabled, match_email_enabled, claim_email_enabled, updated_at
         FROM notification_preferences
         WHERE user_id = $1`,
        [event.recipient_user_id],
      ),
    ]);

    const user = userRes.rows[0];
    const prefs = mapPreferencesRow(prefRes.rows[0]);

    if (!user || !user.is_active || !isEmailEnabledForEvent(prefs, event.event_type)) {
      await client.query(
        `UPDATE notification_outbox
         SET status = 'SKIPPED', dispatched_at = NOW(), last_error = NULL
         WHERE id = $1`,
        [event.id],
      );
      await client.query("COMMIT");
      return "SKIPPED";
    }

    const payload = event.payload ?? {};
    const emailMsg = buildNotificationEmail({
      to: user.email,
      fullName: user.full_name,
      subject: payload.subject || "LostLoop Notification",
      title: payload.title || "LostLoop Update",
      message: payload.message || "You have a new update in LostLoop.",
      actionPath: payload.actionPath || "/",
      actionLabel: payload.actionLabel || "View in LostLoop",
    });

    try {
      await getEmailProvider().sendEmail(emailMsg);
      await client.query(
        `UPDATE notification_outbox
         SET status = 'DISPATCHED',
             attempts = attempts + 1,
             dispatched_at = NOW(),
             last_error = NULL
         WHERE id = $1`,
        [event.id],
      );
      await client.query("COMMIT");
      return "DISPATCHED";
    } catch (sendErr) {
      if (sendErr instanceof EmailDeferredError) {
        await client.query(
          `UPDATE notification_outbox
           SET status = 'PENDING',
               last_error = $1,
               next_retry_at = NOW() + INTERVAL '24 hours'
           WHERE id = $2`,
          ["EMAIL_DEFERRED: email delivery is deferred", event.id],
        );
        await client.query("COMMIT");
        logger.info({ outboxId: event.id }, "Notification email delivery deferred; outbox record preserved as PENDING");
        return "DEFERRED";
      }

      const nextAttempts = event.attempts + 1;
      const errMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
      const nextStatus = nextAttempts >= maxAttempts ? "FAILED" : "PENDING";
      const backoffSeconds = Math.min(300, Math.pow(2, nextAttempts) * 2);

      await client.query(
        `UPDATE notification_outbox
         SET status = $1,
             attempts = $2,
             last_error = $3,
             next_retry_at = NOW() + ($4 || ' seconds')::interval
         WHERE id = $5`,
        [nextStatus, nextAttempts, errMsg.slice(0, 500), String(backoffSeconds), event.id],
      );
      await client.query("COMMIT");
      logger.warn({ outboxId: event.id, nextAttempts, nextStatus }, "Notification email delivery failed");
      throw sendErr;
    }
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore if already committed
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function listPendingOutboxIds(limit = 50): Promise<string[]> {
  const pool = getPool();
  const res = await pool.query<{ id: string }>(
    `SELECT id
     FROM notification_outbox
     WHERE status = 'PENDING'
       AND next_retry_at <= NOW()
     ORDER BY created_at ASC
     LIMIT $1`,
    [limit],
  );
  return res.rows.map((r) => r.id);
}
