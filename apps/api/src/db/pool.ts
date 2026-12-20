import { Pool } from "pg";
import { getEnv } from "../config/env.js";
import { logger } from "../config/logger.js";

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    const env = getEnv();
    pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DB_POOL_MAX,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
      query_timeout: env.DB_QUERY_TIMEOUT_MS,
    });

    pool.on("error", (err) => {
      logger.error({ err }, "Unexpected PostgreSQL pool error");
    });
  }
  return pool;
}

export interface DatabaseHealth {
  connected: boolean;
  latencyMs: number;
  extensions: {
    vector: boolean;
    postgis: boolean;
  };
  error?: string;
}

export async function checkDatabaseHealth(): Promise<DatabaseHealth> {
  const startedAt = performance.now();
  try {
    const db = getPool();
    await db.query("SELECT 1");

    const extResult = await db.query<{ extname: string }>(
      "SELECT extname FROM pg_extension WHERE extname IN ('vector', 'postgis')",
    );
    const installed = new Set(extResult.rows.map((row) => row.extname));
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;

    return {
      connected: true,
      latencyMs,
      extensions: {
        vector: installed.has("vector"),
        postgis: installed.has("postgis"),
      },
    };
  } catch (err) {
    const latencyMs = Math.round((performance.now() - startedAt) * 100) / 100;
    return {
      connected: false,
      latencyMs,
      extensions: {
        vector: false,
        postgis: false,
      },
      error: err instanceof Error ? err.message : "Database connection failed",
    };
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
