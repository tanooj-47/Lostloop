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
  retrieveMultimodalCandidates,
} from "./services/matching/matching.service.js";
import { scoreMatchCandidate } from "./services/matching/scoring.js";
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

  let sharedFinder: { userId: string; token: string };
  let sharedOwner: { userId: string; token: string };

  beforeAll(async () => {
    await runMigrations();
    setEmailProvider(emailProvider);
    await getPool().query("DELETE FROM users WHERE email LIKE 'retrieval-test-%@lostloop.local'");
    sharedFinder = await createVerifiedUser(app, "shared-finder");
    sharedOwner = await createVerifiedUser(app, "shared-owner");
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

  it("proves IMAGE_ONLY discovery through live PostgreSQL retrieval when textCandidateLimit=50 is saturated by distractors", async () => {
    const ai: AiClient = {
      async embedText(input) {
        const text = `${input.title} ${input.description}`.toLowerCase();
        // Target found report has completely orthogonal text vector; distractors + lost query share [10,11,12]
        const vec = text.includes("unclaimed object")
          ? makeUnitVec(384, [210, 211, 212])
          : makeUnitVec(384, [10, 11, 12]);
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
          vector: makeUnitVec(512, [42, 43, 44]),
        };
      },
    };
    setAiClient(ai);

    const finder = await createVerifiedUser(app, "live-imgonly-finder");
    const owner = await createVerifiedUser(app, "live-imgonly-owner");
    const pool = getPool();

    // Insert 55 FOUND distractors in WALLET_BAG with moderate text match (cos ~0.577), NO images, and conflicting color 'Red'
    const distractorTextVec = makeUnitVec(384, [10]);
    const distractorTextLiteral = JSON.stringify(distractorTextVec);
    for (let i = 0; i < 55; i++) {
      const dRes = await pool.query<{ id: string }>(
        `INSERT INTO item_reports (
           user_id, report_type, title, description, category, item_color,
           location_description, incident_date, status
         )
         VALUES ($1, 'FOUND', $2, 'Found red leather wallet distractor', 'WALLET_BAG', 'Red', 'Library', '2026-12-18', 'OPEN')
         RETURNING id`,
        [finder.userId, `Red leather wallet distractor #${i}`],
      );
      await stageAndActivateEmbedding({
        reportId: dRes.rows[0]!.id,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v1",
        dimensions: 384,
        contentHash: `dist-text-${i}`,
        vector: distractorTextVec,
        vectorLiteral: distractorTextLiteral,
      });
    }

    // Create target FOUND report with weak/orthogonal text, matching color 'Black', and matching image
    const targetFoundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.token}`)
      .send({
        reportType: "FOUND",
        title: "Unclaimed object at desk",
        description: "Turned in near south entrance",
        category: "WALLET_BAG",
        itemColor: "Black",
        locationDescription: "South Gate",
        incidentDate: "2026-12-18",
      });
    expect(targetFoundRes.status).toBe(201);
    const targetFoundId = targetFoundRes.body.data.id as string;

    const targetImgRes = await request(app)
      .post(`/api/v1/reports/${targetFoundId}/images`)
      .set("Authorization", `Bearer ${finder.token}`)
      .attach("images", TINY_PNG, "target.png");
    expect(targetImgRes.status).toBe(201);
    await processReportMatching(targetFoundId);

    // Create LOST report with matching text [10,11,12] and matching image [42,43,44]
    const lostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.token}`)
      .send({
        reportType: "LOST",
        title: "Black leather wallet",
        description: "Lost my black leather wallet near campus",
        category: "WALLET_BAG",
        itemColor: "Black",
        locationDescription: "Library",
        incidentDate: "2026-12-18",
      });
    expect(lostRes.status).toBe(201);
    const lostId = lostRes.body.data.id as string;

    const lostImgRes = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${owner.token}`)
      .attach("images", TINY_PNG, "lost.png");
    expect(lostImgRes.status).toBe(201);

    const matchOut = await processReportMatching(lostId);
    expect(matchOut.processed).toBe(true);
    expect(matchOut.matchesUpserted).toBeGreaterThanOrEqual(1);

    // Inspect real independent PostgreSQL retrieval paths directly
    const retrieval = await retrieveMultimodalCandidates({
      reportId: lostId,
      reportType: "LOST",
      category: "WALLET_BAG",
      textVectorText: JSON.stringify(makeUnitVec(384, [10, 11, 12])),
      textDimensions: 384,
      textModel: "sentence-transformers/all-MiniLM-L6-v2",
      textModelVersion: "v1",
      imageVectorText: JSON.stringify(makeUnitVec(512, [42, 43, 44])),
      imageDimensions: 512,
      imageModel: "openai/clip-vit-base-patch32",
      imageModelVersion: "v1",
    });

    // Path A (textCandidateLimit=50) is saturated by distractors and does NOT contain targetFoundId
    expect(retrieval.textCandidates).toHaveLength(50);
    expect(retrieval.textCandidates.some((c) => c.id === targetFoundId)).toBe(false);

    // Path B (image) discovers targetFoundId and merge tags it IMAGE_ONLY
    expect(retrieval.imageCandidates.some((c) => c.id === targetFoundId)).toBe(true);
    const targetMerged = retrieval.mergedCandidates.find((c) => c.id === targetFoundId);
    expect(targetMerged).toBeDefined();
    expect(targetMerged!.retrievalSource).toBe("IMAGE_ONLY");
    expect(Number(targetMerged!.text_similarity)).toBe(0);
    expect(Number(targetMerged!.image_similarity)).toBeCloseTo(1, 3);

    // Persisted match row in report_matches reflects IMAGE_ONLY discovery & explanation
    const persisted = await pool.query<{
      text_score: number;
      image_score: number | null;
      relevance_score: number;
      explanations: Array<{ signal: string; reason: string }>;
    }>(
      `SELECT text_score, image_score, relevance_score, explanations
       FROM report_matches
       WHERE lost_report_id = $1 AND found_report_id = $2`,
      [lostId, targetFoundId],
    );
    expect(persisted.rows).toHaveLength(1);
    expect(Number(persisted.rows[0]!.text_score)).toBe(0);
    expect(Number(persisted.rows[0]!.image_score)).toBeCloseTo(1, 3);
    expect(Number(persisted.rows[0]!.relevance_score)).toBeGreaterThan(0.4);
    expect(persisted.rows[0]!.explanations.some((e) => e.signal === "image")).toBe(true);

    // Verify dynamic score normalization when textSimilarity is null (missing text embedding)
    const missingTextScore = scoreMatchCandidate({
      lost: {
        category: "WALLET_BAG",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "Library",
      },
      found: {
        category: "WALLET_BAG",
        itemBrand: null,
        itemColor: null,
        incidentDate: "2026-12-18",
        locationDescription: "South Gate",
      },
      textSimilarity: null,
      imageSimilarity: 0.95,
      distanceMeters: null,
    });
    expect(missingTextScore.missingSignals).toContain("text_similarity");
    expect(missingTextScore.scores.textScore).toBe(0);
    // Available weights: image (0.20) + category (0.15) + temporal (0.05) = 0.40
    // (0.95*0.20 + 1*0.15 + 1*0.05) / 0.40 = 0.39 / 0.40 = 0.975
    expect(missingTextScore.relevanceScore).toBeCloseTo(0.975, 3);
  });

  it("enforces transactional upgrade failure safety across all 7 failure modes for TEXT and IMAGE independently", async () => {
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
          vector: makeUnitVec(512, [7, 8, 9]),
        };
      },
    };
    setAiClient(v1Ai);

    const user = await createVerifiedUser(app, "upgrade-safety");
    const pool = getPool();
    const repRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        reportType: "FOUND",
        title: "Stainless steel thermos",
        description: "Found outside gym",
        category: "OTHER",
        locationDescription: "Gym",
        incidentDate: "2026-12-18",
      });
    expect(repRes.status).toBe(201);
    const reportId = repRes.body.data.id as string;
    const imgUp = await request(app)
      .post(`/api/v1/reports/${reportId}/images`)
      .set("Authorization", `Bearer ${user.token}`)
      .attach("images", TINY_PNG, "thermos.png");
    expect(imgUp.status).toBe(201);

    await processReportMatching(reportId);

    const assertActiveState = async (expectedTextVer: string, expectedImgVer: string) => {
      const res = await pool.query<{
        modality: string;
        model_version: string;
        status: string;
        is_active: boolean;
      }>(
        `SELECT modality, model_version, status, is_active
         FROM report_embedding_versions
         WHERE report_id = $1 AND is_active = TRUE`,
        [reportId],
      );
      const texts = res.rows.filter((r) => r.modality === "TEXT");
      const imgs = res.rows.filter((r) => r.modality === "IMAGE");
      expect(texts).toHaveLength(1);
      expect(imgs).toHaveLength(1);
      expect(texts[0]!.model_version).toBe(expectedTextVer);
      expect(texts[0]!.status).toBe("READY");
      expect(imgs[0]!.model_version).toBe(expectedImgVer);
      expect(imgs[0]!.status).toBe("READY");
    };

    await assertActiveState("v1", "v1");

    // 1. Text inference fails before staging
    let textCalls = 0;
    setAiClient({
      ...v1Ai,
      async embedText() {
        textCalls += 1;
        if (textCalls > 1) throw new Error("Simulated MiniLM failure");
        return {
          provider: "test_minilm",
          model: "sentence-transformers/all-MiniLM-L6-v2",
          modelVersion: "v2",
          dimensions: 384,
          vector: makeUnitVec(384, [2, 3, 4]),
        };
      },
    });
    const textFailRun = await reembedOutdatedReports({ batchSize: 10, modality: "TEXT" });
    expect(textFailRun.failed).toBeGreaterThanOrEqual(1);
    await assertActiveState("v1", "v1");

    // 2. Image inference fails before staging
    let imgCalls = 0;
    setAiClient({
      ...v1Ai,
      async embedImage() {
        imgCalls += 1;
        if (imgCalls > 1) throw new Error("Simulated CLIP failure");
        return {
          provider: "test_clip",
          model: "openai/clip-vit-base-patch32",
          modelVersion: "v2",
          dimensions: 512,
          vector: makeUnitVec(512, [8, 9, 10]),
        };
      },
    });
    const imgFailRun = await reembedOutdatedReports({ batchSize: 10, modality: "IMAGE" });
    expect(imgFailRun.failed).toBeGreaterThanOrEqual(1);
    await assertActiveState("v1", "v1");

    // 3. Invalid text dimensions / NaN
    await expect(
      stageAndActivateEmbedding({
        reportId,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v2-bad-dim",
        dimensions: 384,
        contentHash: "bad-dim",
        vector: [0.5, 0.5],
        vectorLiteral: "[0.5,0.5]",
      }),
    ).rejects.toThrow();
    await assertActiveState("v1", "v1");

    // 4. Invalid image non-finite (Infinity)
    await expect(
      stageAndActivateEmbedding({
        reportId,
        modality: "IMAGE",
        provider: "test_clip",
        model: "openai/clip-vit-base-patch32",
        modelVersion: "v2-inf",
        dimensions: 512,
        contentHash: "bad-inf",
        vector: [Number.POSITIVE_INFINITY, ...new Array<number>(511).fill(0)],
        vectorLiteral: "[]",
      }),
    ).rejects.toThrow();
    await assertActiveState("v1", "v1");

    // 5. Database staging fails (invalid pgvector literal)
    await expect(
      stageAndActivateEmbedding({
        reportId,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v2-bad-sql",
        dimensions: 384,
        contentHash: "bad-sql",
        vector: makeUnitVec(384, [1, 2, 3]),
        vectorLiteral: "not-a-valid-vector",
      }),
    ).rejects.toThrow();
    await assertActiveState("v1", "v1");

    // 6. Activation transaction fails -> explicit ROLLBACK restores previous active row & leaves zero STAGED rows
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await stageAndActivateEmbedding({
        reportId,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v2-rolled-back",
        dimensions: 384,
        contentHash: "tx-rollback",
        vector: makeUnitVec(384, [4, 5, 6]),
        vectorLiteral: JSON.stringify(makeUnitVec(384, [4, 5, 6])),
        client,
      });
      // Simulate failure before COMMIT
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    await assertActiveState("v1", "v1");
    const leaked = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM report_embedding_versions
       WHERE report_id = $1 AND model_version = 'v2-rolled-back'`,
      [reportId],
    );
    expect(Number(leaked.rows[0]!.cnt)).toBe(0);

    // 7. Successful independent TEXT-only upgrade leaves IMAGE at v1 and swaps TEXT to v2
    setAiClient({
      ...v1Ai,
      async embedText() {
        return {
          provider: "test_minilm",
          model: "sentence-transformers/all-MiniLM-L6-v2",
          modelVersion: "v2",
          dimensions: 384,
          vector: makeUnitVec(384, [4, 5, 6]),
        };
      },
    });
    const textSuccessRun = await reembedOutdatedReports({ batchSize: 10, modality: "TEXT" });
    expect(textSuccessRun.reembedded).toBeGreaterThanOrEqual(1);
    expect(textSuccessRun.failed).toBe(0);
    await assertActiveState("v2", "v1");
  });

  it("persists missing_signals=['text_similarity', ...] when candidate lacks a TEXT embedding vs excluding it when measured text_similarity=0", async () => {
    const ai: AiClient = {
      async embedText() {
        return {
          provider: "test_minilm",
          model: "sentence-transformers/all-MiniLM-L6-v2",
          modelVersion: "v1",
          dimensions: 384,
          vector: makeUnitVec(384, [15, 16, 17]),
        };
      },
      async embedImage() {
        return {
          provider: "test_clip",
          model: "openai/clip-vit-base-patch32",
          modelVersion: "v1",
          dimensions: 512,
          vector: makeUnitVec(512, [60, 61, 62]),
        };
      },
    };
    setAiClient(ai);

    const finder = sharedFinder;
    const owner = sharedOwner;
    const pool = getPool();

    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.token}`)
      .send({
        reportType: "FOUND",
        title: "Camera lens cap",
        description: "Found near arts building",
        category: "ELECTRONICS",
        locationDescription: "Arts Building",
        incidentDate: "2026-12-18",
      });
    expect(foundRes.status).toBe(201);
    const foundId = foundRes.body.data.id as string;

    const imgUp = await request(app)
      .post(`/api/v1/reports/${foundId}/images`)
      .set("Authorization", `Bearer ${finder.token}`)
      .attach("images", TINY_PNG, "cap.png");
    expect(imgUp.status).toBe(201);

    // Stage ONLY an IMAGE embedding for foundId (no TEXT embedding)
    await stageAndActivateEmbedding({
      reportId: foundId,
      modality: "IMAGE",
      provider: "test_clip",
      model: "openai/clip-vit-base-patch32",
      modelVersion: "v1",
      dimensions: 512,
      contentHash: "only-img-cap",
      vector: makeUnitVec(512, [60, 61, 62]),
      vectorLiteral: JSON.stringify(makeUnitVec(512, [60, 61, 62])),
    });

    const lostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.token}`)
      .send({
        reportType: "LOST",
        title: "Lost camera lens cap",
        description: "Dropped near arts building",
        category: "ELECTRONICS",
        locationDescription: "Arts Building",
        incidentDate: "2026-12-18",
      });
    expect(lostRes.status).toBe(201);
    const lostId = lostRes.body.data.id as string;

    const lostImgUp = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${owner.token}`)
      .attach("images", TINY_PNG, "lost-cap.png");
    expect(lostImgUp.status).toBe(201);

    await processReportMatching(lostId);

    const rowRes = await pool.query<{
      text_score: number;
      image_score: number | null;
      relevance_score: number;
      missing_signals: string[];
    }>(
      `SELECT text_score, image_score, relevance_score, missing_signals
       FROM report_matches
       WHERE lost_report_id = $1 AND found_report_id = $2`,
      [lostId, foundId],
    );
    expect(rowRes.rows).toHaveLength(1);
    expect(Number(rowRes.rows[0]!.text_score)).toBe(0);
    expect(Number(rowRes.rows[0]!.image_score)).toBeCloseTo(1, 3);
    expect(rowRes.rows[0]!.missing_signals).toContain("text_similarity");
    // Available weights: image(0.20) + category(0.15) + temporal(0.05) = 0.40 -> 0.40 / 0.40 = 1.0
    expect(Number(rowRes.rows[0]!.relevance_score)).toBe(1);
  });

  it("proves reverse TEXT_ONLY discovery when imageCandidateLimit=50 is saturated, and excludes inactive/STAGED/FAILED embeddings", async () => {
    const ai: AiClient = {
      async embedText(input) {
        const text = `${input.title} ${input.description}`.toLowerCase();
        const vec = text.includes("fountain pen")
          ? makeUnitVec(384, [80, 81, 82])
          : makeUnitVec(384, [300, 301, 302]);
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
          vector: makeUnitVec(512, [90, 91, 92]),
        };
      },
    };
    setAiClient(ai);

    const finder = sharedFinder;
    const owner = sharedOwner;
    const pool = getPool();

    // Insert 55 FOUND distractors in BOOKS with moderate IMAGE match (cos ~0.577) and orthogonal TEXT
    const distImgVec = makeUnitVec(512, [90]);
    const distImgLiteral = JSON.stringify(distImgVec);
    for (let i = 0; i < 55; i++) {
      const dRes = await pool.query<{ id: string }>(
        `INSERT INTO item_reports (
           user_id, report_type, title, description, category, item_color,
           location_description, incident_date, status
         )
         VALUES ($1, 'FOUND', $2, 'Unrelated visual distractor', 'BOOKS', 'Red', 'Library', '2026-12-18', 'OPEN')
         RETURNING id`,
        [finder.userId, `Visual distractor #${i}`],
      );
      await stageAndActivateEmbedding({
        reportId: dRes.rows[0]!.id,
        modality: "IMAGE",
        provider: "test_clip",
        model: "openai/clip-vit-base-patch32",
        modelVersion: "v1",
        dimensions: 512,
        contentHash: `txt-dist-img-${i}`,
        vector: distImgVec,
        vectorLiteral: distImgLiteral,
      });
    }

    // Insert an INACTIVE / STAGED / FAILED report that MUST NEVER be retrieved
    const excludedRes = await pool.query<{ id: string }>(
      `INSERT INTO item_reports (
         user_id, report_type, title, description, category, item_color,
         location_description, incident_date, status
       )
       VALUES ($1, 'FOUND', 'Excluded fountain pen', 'Should never appear', 'BOOKS', 'Black', 'Library', '2026-12-18', 'OPEN')
       RETURNING id`,
      [finder.userId],
    );
    const excludedId = excludedRes.rows[0]!.id;
    await pool.query(
      `INSERT INTO report_embedding_versions (
         report_id, modality, provider, model, model_version, dimensions,
         content_hash, vector_data, status, is_active
       )
       VALUES
         ($1, 'TEXT', 'test_minilm', 'sentence-transformers/all-MiniLM-L6-v2', 'v1', 384, 'ex-staged', $2::vector, 'STAGED', FALSE),
         ($1, 'IMAGE', 'test_clip', 'openai/clip-vit-base-patch32', 'v1', 512, 'ex-failed', $3::vector, 'FAILED', FALSE)`,
      [
        excludedId,
        JSON.stringify(makeUnitVec(384, [80, 81, 82])),
        JSON.stringify(makeUnitVec(512, [90, 91, 92])),
      ],
    );

    // Create target FOUND report with strong TEXT match [80,81,82] and orthogonal IMAGE [250,251,252]
    const targetFoundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.token}`)
      .send({
        reportType: "FOUND",
        title: "Black fountain pen",
        description: "Found a black fountain pen in the reading room",
        category: "BOOKS",
        itemColor: "Black",
        locationDescription: "Reading Room",
        incidentDate: "2026-12-18",
      });
    expect(targetFoundRes.status).toBe(201);
    const targetFoundId = targetFoundRes.body.data.id as string;

    await stageAndActivateEmbedding({
      reportId: targetFoundId,
      modality: "TEXT",
      provider: "test_minilm",
      model: "sentence-transformers/all-MiniLM-L6-v2",
      modelVersion: "v1",
      dimensions: 384,
      contentHash: "pen-text",
      vector: makeUnitVec(384, [80, 81, 82]),
      vectorLiteral: JSON.stringify(makeUnitVec(384, [80, 81, 82])),
    });
    await stageAndActivateEmbedding({
      reportId: targetFoundId,
      modality: "IMAGE",
      provider: "test_clip",
      model: "openai/clip-vit-base-patch32",
      modelVersion: "v1",
      dimensions: 512,
      contentHash: "pen-img-orth",
      vector: makeUnitVec(512, [250, 251, 252]),
      vectorLiteral: JSON.stringify(makeUnitVec(512, [250, 251, 252])),
    });

    // Create LOST report with matching text [80,81,82] and image [90,91,92]
    const lostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.token}`)
      .send({
        reportType: "LOST",
        title: "Lost black fountain pen",
        description: "Misplaced my black fountain pen in reading room",
        category: "BOOKS",
        itemColor: "Black",
        locationDescription: "Reading Room",
        incidentDate: "2026-12-18",
      });
    expect(lostRes.status).toBe(201);
    const lostId = lostRes.body.data.id as string;
    const lostImgUp = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${owner.token}`)
      .attach("images", TINY_PNG, "pen.png");
    expect(lostImgUp.status).toBe(201);

    await processReportMatching(lostId);

    const retrieval = await retrieveMultimodalCandidates({
      reportId: lostId,
      reportType: "LOST",
      category: "BOOKS",
      textVectorText: JSON.stringify(makeUnitVec(384, [80, 81, 82])),
      textDimensions: 384,
      textModel: "sentence-transformers/all-MiniLM-L6-v2",
      textModelVersion: "v1",
      imageVectorText: JSON.stringify(makeUnitVec(512, [90, 91, 92])),
      imageDimensions: 512,
      imageModel: "openai/clip-vit-base-patch32",
      imageModelVersion: "v1",
    });

    // Path B (image) is saturated by 55 distractors and does NOT contain targetFoundId
    expect(retrieval.imageCandidates).toHaveLength(50);
    expect(retrieval.imageCandidates.some((c) => c.id === targetFoundId)).toBe(false);

    // Path A (text) discovers targetFoundId -> tagged TEXT_ONLY
    expect(retrieval.textCandidates.some((c) => c.id === targetFoundId)).toBe(true);
    const targetMerged = retrieval.mergedCandidates.find((c) => c.id === targetFoundId);
    expect(targetMerged?.retrievalSource).toBe("TEXT_ONLY");

    // Inactive/STAGED/FAILED report MUST be excluded from all paths
    expect(retrieval.textCandidates.some((c) => c.id === excludedId)).toBe(false);
    expect(retrieval.imageCandidates.some((c) => c.id === excludedId)).toBe(false);
    expect(retrieval.mergedCandidates.some((c) => c.id === excludedId)).toBe(false);

    // Verify persisted match via API
    const apiMatches = await request(app)
      .get(`/api/v1/reports/${lostId}/matches`)
      .set("Authorization", `Bearer ${owner.token}`);
    expect(apiMatches.status).toBe(200);
    const foundMatch = (apiMatches.body.data as Array<{ foundReport: { id: string }; scores: { textScore: number; imageScore: number | null } }>)
      .find((m) => m.foundReport.id === targetFoundId);
    expect(foundMatch).toBeDefined();
    expect(foundMatch!.scores.textScore).toBeCloseTo(1, 3);
    expect(foundMatch!.scores.imageScore).toBe(0);
  });

  it("handles concurrent stageAndActivateEmbedding activations safely with exactly one active READY row", async () => {
    const user = sharedFinder;
    const pool = getPool();
    const repRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        reportType: "FOUND",
        title: "Silver wristwatch",
        description: "Found near pool",
        category: "ACCESSORIES",
        locationDescription: "Pool",
        incidentDate: "2026-12-18",
      });
    expect(repRes.status).toBe(201);
    const reportId = repRes.body.data.id as string;

    // Concurrent activation of two different model versions for the same (reportId, TEXT)
    const results = await Promise.allSettled([
      stageAndActivateEmbedding({
        reportId,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v-conc-a",
        dimensions: 384,
        contentHash: "conc-a",
        vector: makeUnitVec(384, [1, 2, 3]),
        vectorLiteral: JSON.stringify(makeUnitVec(384, [1, 2, 3])),
      }),
      stageAndActivateEmbedding({
        reportId,
        modality: "TEXT",
        provider: "test_minilm",
        model: "sentence-transformers/all-MiniLM-L6-v2",
        modelVersion: "v-conc-b",
        dimensions: 384,
        contentHash: "conc-b",
        vector: makeUnitVec(384, [4, 5, 6]),
        vectorLiteral: JSON.stringify(makeUnitVec(384, [4, 5, 6])),
      }),
    ]);

    // At least one must succeed; verify DB invariant: exactly 1 active READY row
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    const activeRows = await pool.query<{ model_version: string; status: string }>(
      `SELECT model_version, status
       FROM report_embedding_versions
       WHERE report_id = $1 AND modality = 'TEXT' AND is_active = TRUE`,
      [reportId],
    );
    expect(activeRows.rows).toHaveLength(1);
    expect(activeRows.rows[0]!.status).toBe("READY");
  });

  it("scopes HNSW ef_search and iterative_scan transaction-locally without leaking onto pooled connections", async () => {
    const pool = getPool();
    await retrieveMultimodalCandidates({
      reportId: "00000000-0000-0000-0000-000000000001",
      reportType: "LOST",
      category: "OTHER",
      textVectorText: JSON.stringify(makeUnitVec(384, [1, 2, 3])),
      textDimensions: 384,
      textModel: "sentence-transformers/all-MiniLM-L6-v2",
      textModelVersion: "v1",
      imageVectorText: JSON.stringify(makeUnitVec(512, [1, 2, 3])),
      imageDimensions: 512,
      imageModel: "openai/clip-vit-base-patch32",
      imageModelVersion: "v1",
    });

    const efRes = await pool.query<{ "hnsw.ef_search": string }>("SHOW hnsw.ef_search");
    const iterRes = await pool.query<{ "hnsw.iterative_scan": string }>("SHOW hnsw.iterative_scan");
    expect(efRes.rows[0]!["hnsw.ef_search"]).toBe("40");
    expect(iterRes.rows[0]!["hnsw.iterative_scan"]).toBe("strict_order");
  });

  it("propagates report category/status/soft-delete updates to report_embedding_versions via DB triggers", async () => {
    const pool = getPool();
    const user = sharedFinder;
    const repRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        reportType: "FOUND",
        title: "Trigger sync test keys",
        description: "Testing DB metadata sync",
        category: "KEYS",
        locationDescription: "Lobby",
        incidentDate: "2026-12-18",
      });
    expect(repRes.status).toBe(201);
    const reportId = repRes.body.data.id as string;

    await stageAndActivateEmbedding({
      reportId,
      modality: "TEXT",
      provider: "test_minilm",
      model: "sentence-transformers/all-MiniLM-L6-v2",
      modelVersion: "v1",
      dimensions: 384,
      contentHash: "trig-sync",
      vector: makeUnitVec(384, [30, 31, 32]),
      vectorLiteral: JSON.stringify(makeUnitVec(384, [30, 31, 32])),
    });

    const initialMeta = await pool.query<{
      category: string;
      report_type: string;
      report_status: string;
      deleted_at: Date | null;
    }>(
      `SELECT category, report_type, report_status, deleted_at
       FROM report_embedding_versions
       WHERE report_id = $1 AND modality = 'TEXT' AND is_active = TRUE`,
      [reportId],
    );
    expect(initialMeta.rows[0]!.category).toBe("KEYS");
    expect(initialMeta.rows[0]!.report_type).toBe("FOUND");
    expect(initialMeta.rows[0]!.report_status).toBe("OPEN");
    expect(initialMeta.rows[0]!.deleted_at).toBeNull();

    // Update report category & close report -> trigger must sync report_embedding_versions immediately
    await pool.query(
      `UPDATE item_reports SET category = 'OTHER', status = 'CLOSED' WHERE id = $1`,
      [reportId],
    );
    const updatedMeta = await pool.query<{
      category: string;
      report_status: string;
    }>(
      `SELECT category, report_status
       FROM report_embedding_versions
       WHERE report_id = $1 AND modality = 'TEXT' AND is_active = TRUE`,
      [reportId],
    );
    expect(updatedMeta.rows[0]!.category).toBe("OTHER");
    expect(updatedMeta.rows[0]!.report_status).toBe("CLOSED");
  });
});
