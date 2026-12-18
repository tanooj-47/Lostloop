import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setAiClient, type AiClient } from "./services/ai-client.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";
import { processReportMatching } from "./services/matching/matching.service.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";

function makeUnitVec(dims: number, activeIndices: number[]): number[] {
  const vec = new Array<number>(dims).fill(0);
  for (const idx of activeIndices) {
    vec[idx] = 1;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  return norm > 0 ? vec.map((v) => v / norm) : vec;
}

const deterministicAiClient: AiClient = {
  async embedText(input) {
    const text = `${input.title} ${input.description}`.toLowerCase();
    if (text.includes("wallet")) {
      return {
        provider: "test_fake",
        model: "test-v1",
        dimensions: 384,
        vector: makeUnitVec(384, [0, 1, 2]),
      };
    }
    return {
      provider: "test_fake",
      model: "test-v1",
      dimensions: 384,
      vector: makeUnitVec(384, [100, 101, 102]),
    };
  },
  async embedImage() {
    return {
      provider: "test_fake_img",
      model: "test-img-v1",
      dimensions: 128,
      vector: makeUnitVec(128, [0, 1]),
    };
  },
};

function extractToken(text: string): string {
  const match = text.match(/token=([^\s&]+)/);
  if (!match?.[1]) throw new Error("Token not found");
  return decodeURIComponent(match[1]);
}

async function registerAndLogin(
  app: ReturnType<typeof createApp>,
  email: string,
  fullName: string,
): Promise<string> {
  await request(app).post("/api/v1/auth/register").send({
    email,
    password: TEST_PASSWORD,
    fullName,
  });
  const token = extractToken(emailProvider.sent[emailProvider.sent.length - 1]!.text);
  await request(app).post("/api/v1/auth/verify-email").send({ token });
  const loginRes = await request(app).post("/api/v1/auth/login").send({
    email,
    password: TEST_PASSWORD,
  });
  return loginRes.body.data.accessToken as string;
}

describe("Phase 5 AI Matching Integration (PostgreSQL + pgvector + PostGIS)", () => {
  const app = createApp({ authRateLimitMax: 200 });

  beforeAll(async () => {
    setEmailProvider(emailProvider);
    setAiClient(deterministicAiClient);
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    setAiClient(deterministicAiClient);
    await getPool().query("DELETE FROM users WHERE email LIKE '%@lostloop-match.local'");
  });

  afterAll(async () => {
    await getPool().query("DELETE FROM users WHERE email LIKE '%@lostloop-match.local'");
    setAiClient(null);
    await Promise.all([closePool(), closeRedis()]);
  });

  it("matches compatible LOST and FOUND wallets, prevents duplicates, enforces privacy/auth, and handles dismissal", async () => {
    const ownerLostToken = await registerAndLogin(
      app,
      "lost@lostloop-match.local",
      "Lost User",
    );
    const ownerFoundToken = await registerAndLogin(
      app,
      "found@lostloop-match.local",
      "Found User",
    );
    const strangerToken = await registerAndLogin(
      app,
      "stranger@lostloop-match.local",
      "Stranger User",
    );

    const lostWalletRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${ownerLostToken}`)
      .send({
        reportType: "LOST",
        title: "Black leather wallet",
        description: "Lost black leather wallet with small silver logo",
        category: "WALLET_BAG",
        itemColor: "Black",
        itemIdentifiers: "PRIVATE-ID-CARD-999",
        locationDescription: "Main Library",
        incidentDate: "2026-12-16",
      });
    const lostWalletId = lostWalletRes.body.data.id as string;

    const foundWalletRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${ownerFoundToken}`)
      .send({
        reportType: "FOUND",
        title: "Found black leather wallet",
        description: "Black leather wallet found near library",
        category: "WALLET_BAG",
        itemColor: "Black",
        itemIdentifiers: "PRIVATE-FOUND-CONTENTS-888",
        locationDescription: "Library Entrance",
        incidentDate: "2026-12-16",
      });
    const foundWalletId = foundWalletRes.body.data.id as string;

    // Unrelated laptop report should NOT match wallet
    const foundLaptopRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${ownerFoundToken}`)
      .send({
        reportType: "FOUND",
        title: "Silver MacBook Pro",
        description: "Found silver laptop in engineering lab",
        category: "ELECTRONICS",
        itemBrand: "Apple",
        itemColor: "Silver",
        locationDescription: "Engineering Lab",
        incidentDate: "2026-12-16",
      });
    const foundLaptopId = foundLaptopRes.body.data.id as string;

    // Run matching concurrently & repeatedly -> no duplicates
    await Promise.all([
      processReportMatching(lostWalletId),
      processReportMatching(foundWalletId),
      processReportMatching(foundLaptopId),
    ]);
    await processReportMatching(lostWalletId);

    const matchesRes = await request(app)
      .get("/api/v1/matches")
      .set("Authorization", `Bearer ${ownerLostToken}`);
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.data.items).toHaveLength(1);

    const match = matchesRes.body.data.items[0];
    expect(match.lostReport.id).toBe(lostWalletId);
    expect(match.foundReport.id).toBe(foundWalletId);
    expect(match.relevanceScore).toBeGreaterThan(0.8);
    expect(match.status).toBe("SUGGESTED");

    // Privacy: private identifiers never leaked
    const serialized = JSON.stringify(matchesRes.body);
    expect(serialized).not.toContain("PRIVATE-ID-CARD-999");
    expect(serialized).not.toContain("PRIVATE-FOUND-CONTENTS-888");

    // Authorization: stranger cannot view or dismiss match or view report matches
    const strangerMatch = await request(app)
      .get(`/api/v1/matches/${match.id}`)
      .set("Authorization", `Bearer ${strangerToken}`);
    expect(strangerMatch.status).toBe(403);

    const strangerReportMatches = await request(app)
      .get(`/api/v1/reports/${lostWalletId}/matches`)
      .set("Authorization", `Bearer ${strangerToken}`);
    expect(strangerReportMatches.status).toBe(403);

    // Viewed & Dismiss lifecycle
    const viewedRes = await request(app)
      .patch(`/api/v1/matches/${match.id}/viewed`)
      .set("Authorization", `Bearer ${ownerLostToken}`);
    expect(viewedRes.status).toBe(200);
    expect(viewedRes.body.data.status).toBe("VIEWED");

    const dismissRes = await request(app)
      .patch(`/api/v1/matches/${match.id}/dismiss`)
      .set("Authorization", `Bearer ${ownerLostToken}`);
    expect(dismissRes.status).toBe(200);
    expect(dismissRes.body.data.status).toBe("DISMISSED");

    // Re-running matching without material report change must NOT un-dismiss it
    await processReportMatching(lostWalletId);
    const afterRerun = await request(app)
      .get(`/api/v1/matches/${match.id}`)
      .set("Authorization", `Bearer ${ownerLostToken}`);
    expect(afterRerun.body.data.status).toBe("DISMISSED");
  });

  it("allows report creation even when the AI provider fails", async () => {
    setAiClient({
      async embedText() {
        throw new Error("AI service unreachable");
      },
      async embedImage() {
        throw new Error("AI service unreachable");
      },
    });

    const userToken = await registerAndLogin(app, "resilient@lostloop-match.local", "Resilient");
    const createRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${userToken}`)
      .send({
        reportType: "LOST",
        title: "Blue Backpack",
        description: "Left blue backpack on shuttle bus",
        category: "WALLET_BAG",
        locationDescription: "Campus Shuttle",
        incidentDate: "2026-12-16",
      });

    expect(createRes.status).toBe(201);
  });
});
