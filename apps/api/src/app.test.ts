import request from "supertest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { createApp as CreateAppFn } from "./app.js";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://lostloop:lostloop@localhost:5432/lostloop";

const mockCheckDatabaseHealth = vi.fn();
const mockCheckRedisHealth = vi.fn();

vi.mock("./db/pool.js", () => ({
  checkDatabaseHealth: mockCheckDatabaseHealth,
  closePool: vi.fn(),
  getPool: vi.fn(),
}));

vi.mock("./config/redis.js", () => ({
  checkRedisHealth: mockCheckRedisHealth,
  closeRedis: vi.fn(),
  getRedisClient: vi.fn(),
}));

let createApp: typeof CreateAppFn;

beforeAll(async () => {
  ({ createApp } = await import("./app.js"));
});

describe("LostLoop API", () => {
  it("returns 200 on GET /api/v1/health when database, extensions, and redis are healthy", async () => {
    mockCheckDatabaseHealth.mockResolvedValueOnce({
      connected: true,
      latencyMs: 2.15,
      extensions: {
        vector: true,
        postgis: true,
      },
    });
    mockCheckRedisHealth.mockResolvedValueOnce({
      connected: true,
      latencyMs: 1.1,
    });

    const app = createApp();
    const res = await request(app).get("/api/v1/health");

    expect(res.status).toBe(200);
    expect(res.headers["x-request-id"]).toBeTruthy();
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("ok");
    expect(res.body.data.checks.database.status).toBe("up");
    expect(res.body.data.checks.database.extensions).toEqual({
      vector: true,
      postgis: true,
    });
    expect(res.body.data.checks.redis.status).toBe("up");
  });

  it("returns 503 on GET /api/v1/health when database or redis is unreachable", async () => {
    mockCheckDatabaseHealth.mockResolvedValueOnce({
      connected: false,
      latencyMs: 10.5,
      extensions: {
        vector: false,
        postgis: false,
      },
      error: "Connection refused",
    });
    mockCheckRedisHealth.mockResolvedValueOnce({
      connected: false,
      latencyMs: 4.2,
      error: "Connection refused",
    });

    const app = createApp();
    const res = await request(app).get("/api/v1/health");

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe("degraded");
    expect(res.body.data.checks.database.status).toBe("down");
    expect(res.body.data.checks.redis.status).toBe("down");
  });

  it("returns 200 on GET /api/v1/health/live without querying database or redis", async () => {
    const app = createApp();
    const res = await request(app).get("/api/v1/health/live");
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("ok");
    expect(res.body.data.service).toBe("lostloop-api");
  });

  it("returns structured 404 JSON for unknown routes", async () => {
    const app = createApp();
    const res = await request(app).get("/api/v1/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe("NOT_FOUND");
    expect(res.body.error.requestId).toBeTruthy();
  });
});
