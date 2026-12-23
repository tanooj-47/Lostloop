import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "../../middleware/error-handler.js";

const {
  mockDrainMatching,
  mockScheduleReconcile,
  mockDrainDetection,
  mockListOutbox,
  mockProcessOutbox,
  state,
} = vi.hoisted(() => ({
  mockDrainMatching: vi.fn(async () => 2),
  mockScheduleReconcile: vi.fn(async () => null),
  mockDrainDetection: vi.fn(async () => 1),
  mockListOutbox: vi.fn(async () => ["outbox-1"]),
  mockProcessOutbox: vi.fn(async () => "DISPATCHED"),
  state: { cronSecret: "test-cron-secret-32-chars-long-abc", emailProvider: "smtp" },
}));

vi.mock("../../config/env.js", () => ({
  getEnv: () => ({
    INTERNAL_CRON_SECRET: state.cronSecret,
    EMAIL_PROVIDER: state.emailProvider,
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
  }),
}));
vi.mock("../../services/matching/queue.js", () => ({
  drainPendingMatchingJobs: mockDrainMatching,
}));
vi.mock("../../services/admin/detection-queue.service.js", () => ({
  scheduleRecurringReconciliation: mockScheduleReconcile,
  drainPendingDetectionJobs: mockDrainDetection,
}));
vi.mock("../../services/notifications/notification.service.js", () => ({
  listPendingOutboxIds: mockListOutbox,
  processOutboxEvent: mockProcessOutbox,
}));

const { createInternalRouter } = await import("./internal.routes.js");

describe("POST /api/v1/internal/cron/drain", () => {
  beforeEach(() => {
    state.cronSecret = "test-cron-secret-32-chars-long-abc";
    state.emailProvider = "smtp";
    vi.clearAllMocks();
  });

  function buildTestApp() {
    const app = express();
    app.use("/api/v1/internal", createInternalRouter());
    app.use(errorHandler);
    return app;
  }

  it("returns 503 when INTERNAL_CRON_SECRET is not configured", async () => {
    state.cronSecret = "";
    const res = await request(buildTestApp()).post("/api/v1/internal/cron/drain");
    expect(res.status).toBe(503);
  });

  it("returns 401 when Bearer token is missing or invalid", async () => {
    const res = await request(buildTestApp())
      .post("/api/v1/internal/cron/drain")
      .set("Authorization", "Bearer wrong-token");
    expect(res.status).toBe(401);
    expect(mockDrainMatching).not.toHaveBeenCalled();
  });

  it("drains matching, detection, and notification outboxes when authorized", async () => {
    const res = await request(buildTestApp())
      .post("/api/v1/internal/cron/drain")
      .set("Authorization", `Bearer ${state.cronSecret}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      skipped: false,
      matchingDrained: 2,
      detectionDrained: 1,
      notificationsDrained: 1,
      emailDeferred: false,
    });
  });

  it("skips notification outbox draining without retry storm when EMAIL_PROVIDER=deferred", async () => {
    state.emailProvider = "deferred";
    const res = await request(buildTestApp())
      .post("/api/v1/internal/cron/drain")
      .set("Authorization", `Bearer ${state.cronSecret}`);
    expect(res.status).toBe(200);
    expect(mockListOutbox).not.toHaveBeenCalled();
    expect(mockProcessOutbox).not.toHaveBeenCalled();
    expect(res.body.data).toEqual({
      skipped: false,
      matchingDrained: 2,
      detectionDrained: 1,
      notificationsDrained: 0,
      emailDeferred: true,
    });
  });
});
