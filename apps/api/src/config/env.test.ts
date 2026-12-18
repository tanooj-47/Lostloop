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
});
