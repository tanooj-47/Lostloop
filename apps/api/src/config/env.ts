import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRootEnvPath = path.resolve(__dirname, "../../../../.env");

dotenv.config({ path: repoRootEnvPath });
dotenv.config();

const booleanFromString = z
  .enum(["true", "false"])
  .default("false")
  .transform((val) => val === "true");

const trueByDefaultBoolean = z
  .enum(["true", "false"])
  .default("true")
  .transform((val) => val === "true");

const DEV_JWT_SECRET = "lostloop_dev_access_secret_change_in_production_32chars";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_HOST: z.string().min(1).default("0.0.0.0"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    RUN_WORKERS_IN_API: trueByDefaultBoolean,
    ALLOW_HTTP_IN_PROD: booleanFromString,
    API_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(30_000),
    DB_POOL_MAX: z.coerce.number().int().min(2).max(100).default(10),
    DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
    DB_QUERY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
    CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
    APP_BASE_URL: z.string().url().default("http://localhost:5173"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .refine(
        (val) => val.startsWith("postgres://") || val.startsWith("postgresql://"),
        "DATABASE_URL must be a valid PostgreSQL connection string",
      ),
    REDIS_URL: z.string().min(1).default("redis://localhost:6379"),
    AI_SERVICE_URL: z.string().url().default("http://localhost:8000"),

    JWT_ACCESS_SECRET: z
      .string()
      .min(32, "JWT_ACCESS_SECRET must be at least 32 characters")
      .default(DEV_JWT_SECRET),
    JWT_ACCESS_EXPIRES_IN: z.string().min(2).default("15m"),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    COOKIE_SECURE: booleanFromString,
    COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(20),

    EMAIL_PROVIDER: z.enum(["smtp", "memory"]).default("smtp"),
    EMAIL_FROM: z.string().min(1).default("LostLoop <no-reply@lostloop.local>"),
    SMTP_HOST: z.string().min(1).default("localhost"),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(1025),
    SMTP_SECURE: booleanFromString,
    SMTP_USER: z.string().optional().default(""),
    SMTP_PASS: z.string().optional().default(""),

    UPLOAD_DIR: z.string().min(1).default("./uploads"),
    EVIDENCE_UPLOAD_DIR: z.string().min(1).default("./uploads/evidence"),
    MAX_IMAGE_SIZE_BYTES: z.coerce.number().int().min(1024).max(20 * 1024 * 1024).default(5 * 1024 * 1024),
    MAX_IMAGES_PER_REPORT: z.coerce.number().int().min(1).max(10).default(5),
    MAX_EVIDENCE_FILES_PER_CLAIM: z.coerce.number().int().min(1).max(5).default(3),
    MATCH_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.35),
    MATCH_NOTIFY_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.6),
    MATCH_MAX_SUGGESTIONS: z.coerce.number().int().min(1).max(50).default(10),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      if (data.JWT_ACCESS_SECRET === DEV_JWT_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["JWT_ACCESS_SECRET"],
          message: "JWT_ACCESS_SECRET must be explicitly set to a unique secret in production",
        });
      }
      if (data.EMAIL_PROVIDER === "memory") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["EMAIL_PROVIDER"],
          message: "EMAIL_PROVIDER cannot be 'memory' in production",
        });
      }
      if (data.CORS_ORIGIN.split(",").some((o) => o.trim() === "*")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CORS_ORIGIN"],
          message: "CORS_ORIGIN cannot contain wildcard '*' in production",
        });
      }
      if (!data.ALLOW_HTTP_IN_PROD) {
        if (!data.APP_BASE_URL.startsWith("https://")) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["APP_BASE_URL"],
            message: "APP_BASE_URL must use https:// in production (or set ALLOW_HTTP_IN_PROD=true for internal staging)",
          });
        }
        if (!data.COOKIE_SECURE) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["COOKIE_SECURE"],
            message: "COOKIE_SECURE must be true in production (or set ALLOW_HTTP_IN_PROD=true for internal staging)",
          });
        }
      }
    }
    if (data.COOKIE_SAMESITE === "none" && !data.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["COOKIE_SECURE"],
        message: "COOKIE_SECURE must be true when COOKIE_SAMESITE is none",
      });
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): EnvConfig {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}

let cachedEnv: EnvConfig | null = null;

export function getEnv(): EnvConfig {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}
