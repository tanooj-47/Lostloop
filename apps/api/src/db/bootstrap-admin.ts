import { getEnv } from "../config/env.js";
import { logger } from "../config/logger.js";
import { closePool, getPool } from "./pool.js";

const BOOTSTRAP_ADMIN_LOCK_KEY = 918273645;

/**
 * Idempotent first-admin bootstrap: promotes an already-registered, email-verified user
 * identified by BOOTSTRAP_ADMIN_EMAIL to ADMIN only when zero ADMIN accounts exist.
 * Wrapped in a transaction with an advisory lock to prevent concurrent promotion races.
 */
export async function bootstrapFirstAdmin(email?: string): Promise<{ promoted: boolean; reason: string }> {
  const targetEmail = (email ?? process.env.BOOTSTRAP_ADMIN_EMAIL ?? "").trim().toLowerCase();
  if (!targetEmail) {
    return { promoted: false, reason: "BOOTSTRAP_ADMIN_EMAIL not set" };
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [BOOTSTRAP_ADMIN_LOCK_KEY]);

    const existingAdmin = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM users WHERE role = 'ADMIN'",
    );
    if (Number(existingAdmin.rows[0]?.count ?? 0) > 0) {
      await client.query("COMMIT");
      return { promoted: false, reason: "ADMIN account already exists" };
    }

    const res = await client.query<{ id: string }>(
      `UPDATE users
       SET role = 'ADMIN', updated_at = NOW()
       WHERE LOWER(email) = $1
         AND email_verified_at IS NOT NULL
         AND is_active = TRUE
       RETURNING id`,
      [targetEmail],
    );
    await client.query("COMMIT");

    if (res.rowCount === 0) {
      return { promoted: false, reason: "No active, email-verified user found for BOOTSTRAP_ADMIN_EMAIL" };
    }
    return { promoted: true, reason: `Promoted user ${res.rows[0]!.id} to ADMIN` };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("bootstrap-admin.ts")) {
  getEnv();
  bootstrapFirstAdmin()
    .then(async (result) => {
      logger.info(result, "First-admin bootstrap finished");
      await closePool();
    })
    .catch(async (err) => {
      logger.error({ err }, "First-admin bootstrap failed");
      await closePool();
      process.exit(1);
    });
}
