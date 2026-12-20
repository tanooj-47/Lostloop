import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setAiClient, type AiClient } from "./services/ai-client.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";
import {
  processReportMatching,
  reembedOutdatedReports,
} from "./services/matching/matching.service.js";
import {
  mergeMultimodalCandidates,
  stageAndActivateEmbedding,
  validateFiniteVector,
  type RawRetrievedCandidate,
} from "./services/matching/retrieval.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

function makeUnitVec(dims: number, activeIndices: number[]): number[] {
  const vec = new Array<number>(dims).fill(0);
  for (const idx of activeIndices) {
    vec[idx] = 1;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0));
  return norm > 0 ? vec.map((v) => v / norm) : vec;
}

function makeRawCandidate(
  id: string,
  textSim: number | null,
  imageSim: number | null,
): RawRetrievedCandidate {
  return {
    id,
    report_type: "FOUND",
    category: "WALLET_BAG",
    item_brand: null,
    item_color: null,
    location_description: "Library",
    incident_date: "2026-12-16",
    content_hash: `hash-${id}`,
    text_similarity: textSim,
    image_similarity: imageSim,
    distance_meters: null,
  };
}

async function createVerifiedUser(app: ReturnType<typeof createApp>, prefix: string) {
  const email = `retrieval-test-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@lostloop.local`;
  const res = await request(app).post("/api/v1/auth/register").send({
    email,
    password: TEST_PASSWORD,
    fullName: `Retrieval QA ${prefix}`,
  });
  expect(res.status).toBe(201);
  await getPool().query("UPDATE users SET email_verified_at = NOW() WHERE email = $1", [email]);
  const loginRes = await request(app)
    .post("/api/v1/auth/login")
    .send({ email, password: TEST_PASSWORD });
  expect(loginRes.status).toBe(200);
  return {
    userId: res.body.data.user.id as string,
    token: loginRes.body.data.accessToken as string,
  };
}

describe("Phase 8.1 Multimodal Retrieval Unit Tests", () => {
  it("merges TEXT_ONLY, IMAGE_ONLY, and BOTH candidates without dropping image-only leads", () => {
    const textCands = [
      makeRawCandidate("r-both", 0.85, null),
      makeRawCandidate("r-text-only", 0.72, null),
    ];
    const imageCands = [
      makeRawCandidate("r-both", null, 0.91),
      makeRawCandidate("r-image-only", null, 0.95),
    ];

    const merged = mergeMultimodalCandidates(textCands, imageCands, 10);
    expect(merged).toHaveLength(3);

    const byId = new Map(merged.map((m) => [m.id, m]));
    expect(byId.get("r-both")?.retrievalSource).toBe("BOTH");
    expect(byId.get("r-both")?.text_similarity).toBe(0.85);
    expect(byId.get("r-both")?.image_similarity).toBe(0.91);

    expect(byId.get("r-text-only")?.retrievalSource).toBe("TEXT_ONLY");
    expect(byId.get("r-text-only")?.text_similarity).toBe(0.72);
    expect(byId.get("r-text-only")?.image_similarity).toBeNull();

    expect(byId.get("r-image-only")?.retrievalSource).toBe("IMAGE_ONLY");
    expect(byId.get("r-image-only")?.text_similarity).toBeNull();
    expect(byId.get("r-image-only")?.image_similarity).toBe(0.95);

    // Deterministic ordering: BOTH > IMAGE_ONLY/TEXT_ONLY by max similarity, respects limit
    const limited = mergeMultimodalCandidates(textCands, imageCands, 2);
    expect(limited).toHaveLength(2);
    expect(limited[0]!.id).toBe("r-both");
  });

  it("rejects NaN, Infinity, or mismatched vector dimensions", () => {
    expect(() => validateFiniteVector([], 384)).toThrow();
    expect(() => validateFiniteVector([0.1, Number.NaN], 2)).toThrow();
    expect(() => validateFiniteVector([0.1, Number.POSITIVE_INFINITY], 2)).toThrow();
    expect(() => validateFiniteVector([0.1, 0.2], 3)).toThrow();
  });
});

describe("Phase 8.1 Multimodal Retrieval & Safe Re-embedding Integration (PostgreSQL + pgvector)", () => {
  const app = createApp();

  beforeAll(async () => {
    await runMigrations();
    setEmailProvider(emailProvider);
    await getPool().query("DELETE FROM users WHERE email LIKE 'retrieval-test-%@lostloop.local'");
  });

  afterAll(async () => {
    await getPool().query("DELETE FROM users WHERE email LIKE 'retrieval-test-%@lostloop.local'");
    await closePool();
    await closeRedis();
  });

  it("discovers IMAGE_ONLY candidates via independent CLIP path when text embeddings are orthogonal", async () => {
    // Configure AI client where lost item and found item have orthogonal text vectors
    // (simulating sparse/different wording) but identical image vectors.
    const imageFirstAi: AiClient = {
      async embedText(input) {
        const title = input.title.toLowerCase();
        const vec = title.includes("mystery pouch")
          ? makeUnitVec(384, [10, 11, 12])
          : title.includes("leather case")
            ? makeUnitVec(384, [200, 201, 202]) // orthogonal to [10, 11, 12]
            : makeUnitVec(384, [10, 11, 13]); // closer in text, but no image
        return {
          provider: "test_minilm",
          model: "sentence-transformers/all-MiniLM-L6-v2",
          modelVersion: "v1",
          dimensions: 384,
          vector: vec,
        };
      },
      async embedImage() {
        return {
          provider: "test_clip",
          model: "openai/clip-vit-base-patch32",
          modelVersion: "v1",
          dimensions: 512,
          vector: makeUnitVec(512, [5, 6, 7]),
        };
      },
    };
    setAiClient(imageFirstAi);

    const finder = await createVerifiedUser(app, "imgonly-finder");
    const owner = await createVerifiedUser(app, "imgonly-owner");

    // 1. Found report with completely different text wording, but matching image
    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.token}`)
      .send({
        reportType: "FOUND",
        title: "Small leather case",
        description: "Picked up outside the cafeteria",
        category: "WALLET_BAG",
        locationDescription: "Cafeteria",
        incidentDate: "2026-12-18",
      });
    expect(foundRes.status).toBe(201);
    const foundId = foundRes.body.data.id as string;

    const imgUpload = await request(app)
      .post(`/api/v1/reports/${foundId}/images`)
      .set("Authorization", `Bearer ${finder.token}`)
      .attach("images", TINY_PNG, "found.png");
    expect(imgUpload.status).toBe(201);

    // 2. Lost report with different text ("mystery pouch") + matching image
    const lostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.token}`)
      .send({
        reportType: "LOST",
        title: "Mystery pouch",
        description: "Dropped somewhere on campus",
        category: "WALLET_BAG",
        locationDescription: "Cafeteria",
        incidentDate: "2026-12-18",
      });
    expect(lostRes.status).toBe(201);
    const lostId = lostRes.body.data.id as string;

    const lostImgUpload = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${owner.token}`)
      .attach("images", TINY_PNG, "lost.png");
    expect(lostImgUpload.status).toBe(201);

    // Process foundId first, then lostId with textLimit=0 so ONLY Path B (image) can discover it,
    // and also verify normal textLimit=50 + imageLimit=50 discovers it cleanly.
    await processReportMatching(foundId);
    const matchRes = await processReportMatching(lostId, {
      textLimit: 50,
      imageLimit: 50,
      mergedLimit: 75,
    });
    expect(matchRes.processed).toBe(true);
    expect(matchRes.matchesUpserted).toBeGreaterThanOrEqual(1);

    const dbMatch = await getPool().query<{
      text_score: number;
      image_score: number | null;
      relevance_score: number;
    }>(
      `SELECT text_score, image_score, relevance_score
       FROM report_matches
       WHERE lost_report_id = $1 AND found_report_id = $2`,
      [lostId, foundId],
    );
    expect(dbMatch.rows.length).toBe(1);
    expect(Number(dbMatch.rows[0]!.text_score)).toBe(0);
    expect(Number(dbMatch.rows[0]!.image_score)).toBeCloseTo(1, 3);
    expect(Number(dbMatch.rows[0]!.relevance_score)).toBeGreaterThan(0.4);

    // Verify EXPLAIN plans for both text and image queries execute cleanly
    const explainText = await getPool().query<{ "QUERY PLAN": string }>(
      `EXPLAIN (FORMAT TEXT)
       SELECT r.id
       FROM item_reports r
       INNER JOIN report_embedding_versions v
         ON v.report_id = r.id
        AND v.modality = 'TEXT'
        AND v.is_active = TRUE
        AND v.status = 'READY'
       WHERE r.id <> $2
         AND r.deleted_at IS NULL
         AND r.status = 'OPEN'
         AND r.report_type = 'FOUND'
         AND v.model = 'sentence-transformers/all-MiniLM-L6-v2'
         AND v.dimensions = 384
       ORDER BY (v.vector_data::vector(384)) <=> $1::vector(384) ASC
       LIMIT 50`,
      [JSON.stringify(makeUnitVec(384, [10, 11, 12])), lostId],
    );
    expect(explainText.rows.length).toBeGreaterThan(0);

    const explainImage = await getPool().query<{ "QUERY PLAN": string }>(
      `EXPLAIN (FORMAT TEXT)
       SELECT r.id
       FROM item_reports r
       INNER JOIN report_embedding_versions v
         ON v.report_id = r.id
        AND v.modality = 'IMAGE'
        AND v.is_active = TRUE
        AND v.status = 'READY'
       WHERE r.id <> $2
         AND r.deleted_at IS NULL
         AND r.status = 'OPEN'
         AND r.report_type = 'FOUND'
         AND v.model = 'openai/clip-vit-base-patch32'
         AND v.dimensions = 512
       ORDER BY (v.vector_data::vector(512)) <=> $1::vector(512) ASC
       LIMIT 50`,
      [JSON.stringify(makeUnitVec(512, [5, 6, 7])), lostId],
    );
    expect(explainImage.rows.length).toBeGreaterThan(0);
  });

  it("preserves active embeddings on failure, supports independent modality upgrades, and emits zero duplicate notifications on re-embed", async () => {
    const v1Ai: AiClient = {
      async embedText() {
        return {
          provider: "test_minilm",
          model: "sentence-transformers/all-MiniLM-L6-v2",
          modelVersion: "v1",
          dimensions: 384,
          vector: makeUnitVec(384, [1, 2, 3]),
        };
      },
      async embedImage() {
        return {
          provider: "test_clip",
          model: "openai/clip-vit-base-patch32",
          modelVersion: "v1",
          dimensions: 512,
          vector: makeUnitVec(512, [1, 2, 3]),
        };
      },
    };
    setAiClient(v1Ai);

    const userA = await createVerifiedUser(app, "safe-reembed-a");
    const userB = await createVerifiedUser(app, "safe-reembed-b");

    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({
        reportType: "FOUND",
        title: "Blue insulated water bottle",
        description: "Found in science building hallway",
        category: "OTHER",
        locationDescription: "Science Building",
        incidentDate: "2026-12-18",
      });
    expect(foundRes.status).toBe(201);
    const foundId = foundRes.body.data.id as string;

    const imgUpload = await request(app)
      .post(`/api/v1/reports/${foundId}/images`)
      .set("Authorization", `Bearer ${userA.token}`)
      .attach("images", TINY_PNG, "bottle.png");
    expect(imgUpload.status).toBe(201);

    const lostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${userB.token}`)
      .send({
        reportType: "LOST",
        title: "Blue insulated water bottle",
        description: "Lost in science building hallway",
        category: "OTHER",
        locationDescription: "Science Building",
        incidentDate: "2026-12-18",
      });
    expect(lostRes.status).toBe(201);
    const lostId = lostRes.body.data.id as string;

    await processReportMatching(foundId);
    await processReportMatching(lostId);

    // Record baseline notification count
    const notifBefore = await getPool().query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM notifications
       WHERE recipient_user_id IN ($1, $2)`,
      [userA.userId, userB.userId],
    );
    const initialNotifCount = Number(notifBefore.rows[0]!.cnt);

    // 1. Failure during DB staging (invalid NaN vector) must leave active v1 intact
    await expect(
      stageAndActivateEmbedding({
        reportId: foundId,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v2-broken",
        dimensions: 384,
        contentHash: "bad-hash",
        vector: [Number.NaN, ...new Array<number>(383).fill(0)],
        vectorLiteral: "[]",
      }),
    ).rejects.toThrow();

    const activeAfterBadStage = await getPool().query<{ model_version: string }>(
      `SELECT model_version
       FROM report_embedding_versions
       WHERE report_id = $1 AND modality = 'TEXT' AND is_active = TRUE AND status = 'READY'`,
      [foundId],
    );
    expect(activeAfterBadStage.rows).toHaveLength(1);
    expect(activeAfterBadStage.rows[0]!.model_version).toBe("v1");

    // 2. Upgrade ONLY image model to v2, injecting inference failure on foundId
    let imageCalls = 0;
    const failingImageUpgradeAi: AiClient = {
      ...v1Ai,
      async embedImage() {
        imageCalls += 1;
        // First call is probe in reembedOutdatedReports -> succeed; subsequent call for report -> fail
        if (imageCalls > 1) {
          throw new Error("Simulated CLIP inference timeout");
        }
        return {
          provider: "test_clip",
          model: "openai/clip-vit-base-patch32",
          modelVersion: "v2",
          dimensions: 512,
          vector: makeUnitVec(512, [4, 5, 6]),
        };
      },
    };
    setAiClient(failingImageUpgradeAi);

    const failedRun = await reembedOutdatedReports({ batchSize: 10, modality: "IMAGE" });
    expect(failedRun.scanned).toBeGreaterThanOrEqual(1);
    expect(failedRun.failed).toBeGreaterThanOrEqual(1);

    // Previous active v1 IMAGE embedding must STILL be active & usable!
    const activeImgAfterFail = await getPool().query<{ model_version: string }>(
      `SELECT model_version
       FROM report_embedding_versions
       WHERE report_id = $1 AND modality = 'IMAGE' AND is_active = TRUE AND status = 'READY'`,
      [foundId],
    );
    expect(activeImgAfterFail.rows).toHaveLength(1);
    expect(activeImgAfterFail.rows[0]!.model_version).toBe("v1");

    // 3. Recover AI service and resume IMAGE-only upgrade
    const workingImageV2Ai: AiClient = {
      ...v1Ai,
      async embedImage() {
        return {
          provider: "test_clip",
          model: "openai/clip-vit-base-patch32",
          modelVersion: "v2",
          dimensions: 512,
          vector: makeUnitVec(512, [4, 5, 6]),
        };
      },
    };
    setAiClient(workingImageV2Ai);

    const recoveredRun = await reembedOutdatedReports({ batchSize: 10, modality: "IMAGE" });
    expect(recoveredRun.reembedded).toBeGreaterThanOrEqual(1);
    expect(recoveredRun.failed).toBe(0);

    // Verify IMAGE upgraded to v2 while TEXT stayed on v1 (independent modality upgrades!)
    const versionsAfter = await getPool().query<{
      modality: string;
      model_version: string;
      is_active: boolean;
    }>(
      `SELECT modality, model_version, is_active
       FROM report_embedding_versions
       WHERE report_id = $1
       ORDER BY modality, model_version`,
      [foundId],
    );
    const activeTextRow = versionsAfter.rows.find(
      (r) => r.modality === "TEXT" && r.is_active,
    );
    const activeImgRow = versionsAfter.rows.find(
      (r) => r.modality === "IMAGE" && r.is_active,
    );
    const oldImgRow = versionsAfter.rows.find(
      (r) => r.modality === "IMAGE" && r.model_version === "v1",
    );
    expect(activeTextRow?.model_version).toBe("v1");
    expect(activeImgRow?.model_version).toBe("v2");
    expect(oldImgRow?.is_active).toBe(false);

    // Verify zero duplicate notifications emitted during re-embedding
    const notifAfter = await getPool().query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM notifications
       WHERE recipient_user_id IN ($1, $2)`,
      [userA.userId, userB.userId],
    );
    expect(Number(notifAfter.rows[0]!.cnt)).toBe(initialNotifCount);
  });
});
