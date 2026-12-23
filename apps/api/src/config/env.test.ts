import { describe, expect, it } from "vitest";
import { parseEnv } from "./env.js";

describe("parseEnv", () => {
  it("parses valid environment variables with defaults", () => {
    const env = parseEnv({
      DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
    });

    expect(env.NODE_ENV).toBe("development");
    expect(env.API_PORT).toBe(4000);
    expect(env.CORS_ORIGIN).toBe("http://localhost:5173");
    expect(env.DATABASE_URL).toBe("postgresql://lostloop:secret@localhost:5432/lostloop");
  });

  it("throws when DATABASE_URL is missing", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/i);
  });

  it("throws when DATABASE_URL is not a PostgreSQL URL", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "mongodb://localhost:27017/lostloop",
      }),
    ).toThrow(/PostgreSQL/i);
  });

  it("throws when API_PORT is out of range", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
        API_PORT: "99999",
      }),
    ).toThrow(/API_PORT/i);
  });

  it("rejects the default dev JWT_ACCESS_SECRET in production", () => {
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
      }),
    ).toThrow(/JWT_ACCESS_SECRET/i);
  });

  it("rejects COOKIE_SAMESITE=none when COOKIE_SECURE is false", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
        COOKIE_SAMESITE: "none",
        COOKIE_SECURE: "false",
      }),
    ).toThrow(/COOKIE_SECURE/i);
  });

  it("rejects memory email, wildcard CORS, non-HTTPS APP_BASE_URL, and insecure cookies in production", () => {
    const prodSecret = "prod_secret_at_least_32_characters_long_12345";
    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://lostloop:secret@db:5432/lostloop",
        JWT_ACCESS_SECRET: prodSecret,
        EMAIL_PROVIDER: "memory",
        APP_BASE_URL: "https://lostloop.example.com",
        COOKIE_SECURE: "true",
      }),
    ).toThrow(/EMAIL_PROVIDER/i);

    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://lostloop:secret@db:5432/lostloop",
        JWT_ACCESS_SECRET: prodSecret,
        CORS_ORIGIN: "*",
        APP_BASE_URL: "https://lostloop.example.com",
        COOKIE_SECURE: "true",
      }),
    ).toThrow(/CORS_ORIGIN/i);

    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://lostloop:secret@db:5432/lostloop",
        JWT_ACCESS_SECRET: prodSecret,
        APP_BASE_URL: "http://lostloop.example.com",
        COOKIE_SECURE: "false",
      }),
    ).toThrow(/APP_BASE_URL/i);
  });

  it("accepts a valid production configuration", () => {
    const env = parseEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://lostloop:secret@db:5432/lostloop",
      JWT_ACCESS_SECRET: "prod_secret_at_least_32_characters_long_12345",
      CORS_ORIGIN: "https://lostloop.example.com",
      APP_BASE_URL: "https://lostloop.example.com",
      COOKIE_SECURE: "true",
      EMAIL_PROVIDER: "smtp",
      TRUST_PROXY: "1",
      RUN_WORKERS_IN_API: "false",
    });

    expect(env.NODE_ENV).toBe("production");
    expect(env.TRUST_PROXY).toBe(1);
    expect(env.RUN_WORKERS_IN_API).toBe(false);
    expect(env.DB_STATEMENT_TIMEOUT_MS).toBe(15_000);
  });

  it("allows EMAIL_PROVIDER=deferred in production without Resend credentials, while still requiring RESEND_API_KEY for resend", () => {
    const deferredEnv = parseEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://lostloop:secret@db:5432/lostloop",
      JWT_ACCESS_SECRET: "prod_secret_at_least_32_characters_long_12345",
      CORS_ORIGIN: "https://lostloop.example.com",
      APP_BASE_URL: "https://lostloop.example.com",
      COOKIE_SECURE: "true",
      EMAIL_PROVIDER: "deferred",
    });
    expect(deferredEnv.EMAIL_PROVIDER).toBe("deferred");

    expect(() =>
      parseEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://lostloop:secret@db:5432/lostloop",
        JWT_ACCESS_SECRET: "prod_secret_at_least_32_characters_long_12345",
        CORS_ORIGIN: "https://lostloop.example.com",
        APP_BASE_URL: "https://lostloop.example.com",
        COOKIE_SECURE: "true",
        EMAIL_PROVIDER: "resend",
      }),
    ).toThrow(/RESEND_API_KEY/i);
  });

  it("requires Cloudflare credentials when AI_PROVIDER is cloudflare_workers_ai", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
        AI_PROVIDER: "cloudflare_workers_ai",
      }),
    ).toThrow(/CLOUDFLARE_ACCOUNT_ID/i);

    const env = parseEnv({
      DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
      AI_PROVIDER: "cloudflare_workers_ai",
      CLOUDFLARE_ACCOUNT_ID: "acc-123",
      CLOUDFLARE_API_TOKEN: "tok-123",
      QUEUE_DRIVER: "pg",
    });
    expect(env.AI_PROVIDER).toBe("cloudflare_workers_ai");
    expect(env.AI_EMBEDDING_DIMENSIONS).toBe(512);
    expect(env.AI_WORKERS_MODEL_VERSION).toBe("embeddinggemma-2@v1-512d");
    expect(env.QUEUE_DRIVER).toBe("pg");
  });
});
