import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { demoUuid, seedDemoData } from "./db/seed-demo.js";
import { setAiClient } from "./services/ai-client.js";
import { updateUserRestriction } from "./services/admin/moderation.service.js";

let dbAvailable = true;
const DEMO_TEST_PASSWORD = "DemoTestPassword!2026";

function makeDeterministicCategoryVec(text: string): number[] {
  const dims = 512;
  const vec = new Array<number>(dims).fill(0);
  const tokens = text.toLowerCase().split(/\W+/).filter((t) => t.length >= 3);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i += 1) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    vec[idx] = (vec[idx] ?? 0) + 1;
  }
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

describe("Production Demo Seed, Idempotency & Role Safety", () => {
  beforeAll(async () => {
    try {
      await getPool().query("SELECT 1");
      await runMigrations();
    } catch {
      dbAvailable = false;
    }
  });

  afterAll(async () => {
    if (dbAvailable) {
      // Remove seeded demo reports (cascades to matches, claims, handovers, embeddings, cases, alerts)
      // so other integration tests (e.g. matching.integration.test.ts) do not see stale non-MiniLM reports.
      await getPool().query(
        "DELETE FROM item_reports WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@demo.lostloop.local')",
      );
    }
    setAiClient(null);
    await closePool();
    await closeRedis();
  });

  it("seeds >=10 records per core module idempotently, generates real matches, and preserves role/safety rules", async () => {
    if (!dbAvailable) return;

    setAiClient({
      embedText: async (input) => {
        const text = `${input.title} ${input.description} ${input.category} ${input.itemBrand ?? ""} ${input.itemColor ?? ""}`;
        return {
          provider: "cloudflare_workers_ai",
          model: "@cf/google/embeddinggemma-2",
          modelVersion: "embeddinggemma-2@v1-512d",
          dimensions: 512,
          vector: makeDeterministicCategoryVec(text),
        };
      },
      embedImage: async () => ({
        provider: "cloudflare_workers_ai",
        model: "@cf/google/embeddinggemma-2",
        modelVersion: "embeddinggemma-2@v1-512d",
        dimensions: 512,
        vector: makeDeterministicCategoryVec("image"),
      }),
    });

    const first = await seedDemoData({ demoPassword: DEMO_TEST_PASSWORD });
    expect(first.users.created + first.users.skipped).toBe(7);
    expect(first.lostReports.created + first.lostReports.skipped).toBe(12);
    expect(first.foundReports.created + first.foundReports.skipped).toBe(12);
    expect(first.matchesGenerated).toBeGreaterThanOrEqual(10);
    expect(first.claims.created + first.claims.skipped).toBe(12);
    expect(first.handovers.created + first.handovers.skipped).toBe(10);
    expect(first.notifications.created + first.notifications.skipped).toBe(14);
    expect(first.moderationCases.created + first.moderationCases.skipped).toBe(10);
    expect(first.suspiciousAlerts.created + first.suspiciousAlerts.skipped).toBe(10);
    expect(first.auditLogs.created + first.auditLogs.skipped).toBe(12);

    // Idempotent second run: creates 0 duplicates
    const second = await seedDemoData({ demoPassword: DEMO_TEST_PASSWORD });
    expect(second.users.created).toBe(0);
    expect(second.lostReports.created).toBe(0);
    expect(second.foundReports.created).toBe(0);
    expect(second.claims.created).toBe(0);
    expect(second.handovers.created).toBe(0);
    expect(second.notifications.created).toBe(0);
    expect(second.moderationCases.created).toBe(0);
    expect(second.suspiciousAlerts.created).toBe(0);
    expect(second.auditLogs.created).toBe(0);

    // Verify all 3 roles authenticate via /api/v1/auth/login and RBAC holds
    const app = createApp({ authRateLimitMax: 200 });
    const loginAs = async (email: string) => {
      const res = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: DEMO_TEST_PASSWORD });
      expect(res.status).toBe(200);
      return res.body.data as { accessToken: string; user: { id: string; role: string } };
    };

    const userAuth = await loginAs("aarav.user@demo.lostloop.local");
    const modAuth = await loginAs("meera.mod@demo.lostloop.local");
    const adminAuth = await loginAs("vikram.admin@demo.lostloop.local");

    expect(userAuth.user.role).toBe("USER");
    expect(modAuth.user.role).toBe("MODERATOR");
    expect(adminAuth.user.role).toBe("ADMIN");

    const userAdminRes = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${userAuth.accessToken}`);
    expect(userAdminRes.status).toBe(403);

    const modAdminRes = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${modAuth.accessToken}`);
    expect(modAdminRes.status).toBe(200);

    // Primary shared demo login account cannot be suspended
    await expect(
      updateUserRestriction(
        demoUuid("user:user_aarav"),
        { userId: adminAuth.user.id, role: "ADMIN" },
        { action: "SUSPEND", reason: "Should be blocked for primary demo account" },
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: "DEMO_ACCOUNT_PROTECTED" });

    // Secondary synthetic demo user CAN be suspended and reinstated
    const suspended = await updateUserRestriction(
      demoUuid("user:user_rohan"),
      { userId: adminAuth.user.id, role: "ADMIN" },
      { action: "SUSPEND", reason: "Testing admin suspension workflow" },
    );
    expect(suspended.isCurrentlySuspended).toBe(true);

    const reinstated = await updateUserRestriction(
      demoUuid("user:user_rohan"),
      { userId: adminAuth.user.id, role: "ADMIN" },
      { action: "REINSTATE", reason: "Restoring demo user after check" },
    );
    expect(reinstated.isCurrentlySuspended).toBe(false);
  }, 30_000);
});
