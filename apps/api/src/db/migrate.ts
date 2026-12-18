import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closePool, getPool } from "./pool.js";
import { logger } from "../config/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

export async function runMigrations(): Promise<string[]> {
  const pool = getPool();
  const client = await pool.connect();
  const appliedNow: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const appliedRes = await client.query<{ filename: string }>(
      "SELECT filename FROM schema_migrations ORDER BY filename ASC",
    );
    const appliedSet = new Set(appliedRes.rows.map((row) => row.filename));

    const entries = await fs.readdir(MIGRATIONS_DIR, { withFileTypes: true });
    const sqlFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const filename of sqlFiles) {
      if (appliedSet.has(filename)) {
        continue;
      }

      const filePath = path.join(MIGRATIONS_DIR, filename);
      const sql = await fs.readFile(filePath, "utf8");

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [filename]);
        await client.query("COMMIT");
        appliedNow.push(filename);
        logger.info({ migration: filename }, "Applied SQL migration");
      } catch (err) {
        await client.query("ROLLBACK");
        logger.error({ err, migration: filename }, "Failed SQL migration; rolled back");
        throw err;
      }
    }

    return appliedNow;
  } finally {
    client.release();
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  runMigrations()
    .then(async (applied) => {
      if (applied.length === 0) {
        logger.info("No pending migrations");
      } else {
        logger.info({ count: applied.length, applied }, "Migrations completed");
      }
      await closePool();
    })
    .catch(async (err) => {
      logger.error({ err }, "Migration runner failed");
      await closePool();
      process.exit(1);
    });
}
