import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DeferredEmailProvider, EmailDeferredError } from "./deferred-email-provider.js";
import { ResendEmailProvider } from "./resend-email-provider.js";
import { SmtpEmailProvider } from "./smtp-email-provider.js";

const { mockQuery, mockConnect, envState } = vi.hoisted(() => {
  const query = vi.fn();
  const release = vi.fn();
  return {
    mockQuery: query,
    mockConnect: vi.fn(async () => ({ query, release })),
    envState: {
      NODE_ENV: "production",
      LOG_LEVEL: "silent",
      DATABASE_URL: "postgresql://lostloop:secret@localhost:5432/lostloop",
      QUEUE_DRIVER: "pg",
      AI_PROVIDER: "cloudflare_workers_ai",
      AI_SERVICE_URL: "http://localhost:8000",
      CLOUDFLARE_ACCOUNT_ID: "cf-account",
      CLOUDFLARE_API_TOKEN: "cf-token",
      STORAGE_PROVIDER: "local",
      UPLOAD_DIR: "./uploads",
      EMAIL_PROVIDER: "deferred",
      EMAIL_FROM: "LostLoop <no-reply@lostloop.local>",
      RESEND_API_KEY: "",
      SMTP_HOST: "localhost",
      SMTP_PORT: 1025,
      SMTP_SECURE: false,
      SMTP_USER: "",
      SMTP_PASS: "",
    },
  };
});

vi.mock("../../config/env.js", () => ({
  getEnv: () => envState,
}));

vi.mock("../../db/pool.js", () => ({
  getPool: () => ({ connect: mockConnect, query: mockQuery }),
  checkDatabaseHealth: vi.fn(async () => ({
    connected: true,
    latencyMs: 1.5,
    extensions: { vector: true, postgis: true },
  })),
}));

vi.mock("../../config/redis.js", () => ({
  checkRedisHealth: vi.fn(async () => ({ connected: true, latencyMs: 0 })),
}));

const { getEmailProvider, setEmailProvider } = await import("./index.js");
const { processOutboxEvent } = await import("../notifications/notification.service.js");
const { healthRouter } = await import("../../routes/v1/health.routes.js");

describe("Deferred email mode & provider preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setEmailProvider(null);
    envState.EMAIL_PROVIDER = "deferred";
    envState.RESEND_API_KEY = "";
  });

  it("DeferredEmailProvider throws EmailDeferredError instead of faking success", async () => {
    const provider = new DeferredEmailProvider();
    await expect(
      provider.sendEmail({
        to: "user@example.com",
        subject: "Test",
        text: "Test",
        html: "<p>Test</p>",
      }),
    ).rejects.toBeInstanceOf(EmailDeferredError);
  });

  it("preserves ResendEmailProvider and SmtpEmailProvider behavior", () => {
    expect(() => new ResendEmailProvider({ apiKey: "" })).toThrow(/RESEND_API_KEY/i);
    expect(new ResendEmailProvider({ apiKey: "re_test_key" })).toBeInstanceOf(ResendEmailProvider);
    expect(new SmtpEmailProvider()).toBeInstanceOf(SmtpEmailProvider);
    expect(getEmailProvider()).toBeInstanceOf(DeferredEmailProvider);
  });

  it("preserves notification_outbox as PENDING without incrementing attempts or marking DISPATCHED/FAILED", async () => {
    mockQuery
      .mockResolvedValueOnce({}) // BEGIN
      .mockResolvedValueOnce({
        rows: [
          {
            id: "outbox-1",
            notification_id: "notif-1",
            recipient_user_id: "user-1",
            event_type: "NEW_POTENTIAL_MATCH",
            dedupe_key: "k1",
            payload: { subject: "Match", title: "Match", message: "Found" },
            status: "PENDING",
            attempts: 0,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [{ email: "user@example.com", full_name: "Alice", is_active: true }],
      })
      .mockResolvedValueOnce({ rows: [] }) // default prefs
      .mockResolvedValueOnce({}) // UPDATE notification_outbox
      .mockResolvedValueOnce({}); // COMMIT

    const result = await processOutboxEvent("outbox-1", { maxAttempts: 4 });
    expect(result).toBe("DEFERRED");

    const updateCall = mockQuery.mock.calls.find(
      (call) => typeof call[0] === "string" && call[0].includes("UPDATE notification_outbox"),
    );
    expect(updateCall).toBeTruthy();
    expect(updateCall![0]).toContain("SET status = 'PENDING'");
    expect(updateCall![0]).toContain("INTERVAL '24 hours'");
    expect(updateCall![0]).not.toContain("attempts =");
    expect(updateCall![0]).not.toContain("DISPATCHED");
    expect(updateCall![0]).not.toContain("FAILED");
  });

  it("reports email as not configured in /api/v1/health/ready while keeping API ready", async () => {
    const app = express();
    app.use("/api/v1/health", healthRouter);
    const res = await request(app).get("/api/v1/health/ready");

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("ok");
    expect(res.body.data.checks.email).toEqual({
      status: "down",
      configured: false,
      mode: "deferred",
      details: "Email delivery is deferred (not configured)",
    });
  });
});
