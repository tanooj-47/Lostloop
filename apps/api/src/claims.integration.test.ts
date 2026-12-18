import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";
import { setEvidenceStorageProvider } from "./services/storage/index.js";
import { LocalStorageProvider } from "./services/storage/local-storage-provider.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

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

describe("Phase 4 Claims & Ownership Verification Integration (PostgreSQL + Evidence Storage)", () => {
  const app = createApp({ authRateLimitMax: 200 });
  let tempEvidenceDir: string;

  beforeAll(async () => {
    tempEvidenceDir = await fs.mkdtemp(path.join(os.tmpdir(), "lostloop-test-evidence-"));
    setEmailProvider(emailProvider);
    setEvidenceStorageProvider(new LocalStorageProvider(tempEvidenceDir));
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    await getPool().query("DELETE FROM users WHERE email LIKE '%@lostloop-claims.local'");
  });

  afterAll(async () => {
    await getPool().query("DELETE FROM users WHERE email LIKE '%@lostloop-claims.local'");
    await fs.rm(tempEvidenceDir, { recursive: true, force: true });
    setEvidenceStorageProvider(null);
    await Promise.all([closePool(), closeRedis()]);
  });

  it("enforces claim submission rules, linked LOST validation, duplicate prevention, and private evidence access", async () => {
    const ownerToken = await registerAndLogin(app, "finder@lostloop-claims.local", "Finder User");
    const claimantToken = await registerAndLogin(
      app,
      "claimant@lostloop-claims.local",
      "Claimant User",
    );
    const strangerToken = await registerAndLogin(
      app,
      "stranger@lostloop-claims.local",
      "Stranger User",
    );

    // Create FOUND report by owner
    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        reportType: "FOUND",
        title: "Black Leather Wallet",
        description: "Found near Student Union entrance",
        category: "WALLET_BAG",
        locationDescription: "Student Union",
        incidentDate: "2026-12-15",
      });
    const foundId = foundRes.body.data.id as string;

    // Create LOST report by claimant and another LOST report by stranger
    const claimantLostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${claimantToken}`)
      .send({
        reportType: "LOST",
        title: "Lost Black Wallet",
        description: "Lost my black wallet near Student Union",
        category: "WALLET_BAG",
        locationDescription: "Student Union",
        incidentDate: "2026-12-15",
      });
    const claimantLostId = claimantLostRes.body.data.id as string;

    const strangerLostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${strangerToken}`)
      .send({
        reportType: "LOST",
        title: "Stranger Lost Wallet",
        description: "Lost wallet elsewhere",
        category: "WALLET_BAG",
        locationDescription: "Gym",
        incidentDate: "2026-12-15",
      });
    const strangerLostId = strangerLostRes.body.data.id as string;

    // Cannot claim own FOUND report
    const selfClaim = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        reportId: foundId,
        description: "This is my own found report",
        identifyingDetails: "Secret mark",
      });
    expect(selfClaim.status).toBe(403);

    // Cannot claim a LOST report
    const claimLost = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        reportId: claimantLostId,
        description: "Trying to claim a LOST report",
        identifyingDetails: "Secret mark",
      });
    expect(claimLost.status).toBe(400);

    // Cannot link another user's LOST report
    const badLinked = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimantToken}`)
      .send({
        reportId: foundId,
        description: "Lost near Student Union entrance yesterday",
        identifyingDetails: "Initials AR inside",
        linkedLostReportId: strangerLostId,
      });
    expect(badLinked.status).toBe(400);

    // Unverified user rejected (even with a valid JWT if email_verified_at is cleared)
    await getPool().query(
      "UPDATE users SET email_verified_at = NULL WHERE email = 'stranger@lostloop-claims.local'",
    );
    const unverifiedClaim = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${strangerToken}`)
      .send({
        reportId: foundId,
        description: "Unverified claimant attempt",
        identifyingDetails: "Some mark",
      });
    expect(unverifiedClaim.status).toBe(403);
    expect(unverifiedClaim.body.error.code).toBe("EMAIL_NOT_VERIFIED");

    // Valid claim submission with linked LOST report
    const validClaim = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimantToken}`)
      .send({
        reportId: foundId,
        description: "I dropped this wallet near the Student Union coffee kiosk.",
        identifyingDetails: "Contains green library card and initials AR embossed inside.",
        linkedLostReportId: claimantLostId,
      });
    expect(validClaim.status).toBe(201);
    const claimId = validClaim.body.data.id as string;
    expect(validClaim.body.data.status).toBe("PENDING");

    // Duplicate pending claim rejected
    const dupClaim = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimantToken}`)
      .send({
        reportId: foundId,
        description: "Duplicate pending attempt",
        identifyingDetails: "Same mark",
      });
    expect(dupClaim.status).toBe(409);

    // Upload private evidence attachment (spoofed rejected, valid accepted)
    const spoofedEvidence = await request(app)
      .post(`/api/v1/claims/${claimId}/evidence`)
      .set("Authorization", `Bearer ${claimantToken}`)
      .attach("attachments", Buffer.from("not an image"), {
        filename: "bad.png",
        contentType: "image/png",
      });
    expect(spoofedEvidence.status).toBe(400);

    const uploadEvidence = await request(app)
      .post(`/api/v1/claims/${claimId}/evidence`)
      .set("Authorization", `Bearer ${claimantToken}`)
      .attach("attachments", TINY_PNG, { filename: "receipt.png", contentType: "image/png" });
    expect(uploadEvidence.status).toBe(201);
    const attachmentId = uploadEvidence.body.data[0].id as string;

    // Authorized evidence access: claimant & FOUND owner allowed, stranger gets 403
    const ownerEvidence = await request(app)
      .get(`/api/v1/claims/${claimId}/evidence/${attachmentId}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(ownerEvidence.status).toBe(200);

    const strangerEvidence = await request(app)
      .get(`/api/v1/claims/${claimId}/evidence/${attachmentId}`)
      .set("Authorization", `Bearer ${strangerToken}`);
    expect(strangerEvidence.status).toBe(403);

    const strangerClaim = await request(app)
      .get(`/api/v1/claims/${claimId}`)
      .set("Authorization", `Bearer ${strangerToken}`);
    expect(strangerClaim.status).toBe(403);

    // Public report responses never contain private claim evidence
    const publicList = await request(app).get("/api/v1/reports");
    expect(JSON.stringify(publicList.body)).not.toContain("green library card");
    const publicDetail = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(JSON.stringify(publicDetail.body)).not.toContain("green library card");
  });

  it("supports withdrawal, rejection, approval with competing claim resolution, and concurrent decision safety", async () => {
    const ownerToken = await registerAndLogin(app, "owner2@lostloop-claims.local", "Owner Two");
    const c1Token = await registerAndLogin(app, "c1@lostloop-claims.local", "Claimant One");
    const c2Token = await registerAndLogin(app, "c2@lostloop-claims.local", "Claimant Two");
    const c3Token = await registerAndLogin(app, "c3@lostloop-claims.local", "Claimant Three");

    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        reportType: "FOUND",
        title: "Silver AirPods Pro Case",
        description: "Found in Engineering Building Room 101",
        category: "ELECTRONICS",
        locationDescription: "Engineering Building",
        incidentDate: "2026-12-16",
      });
    const foundId = foundRes.body.data.id as string;

    // C1 submits and withdraws
    const c1Res = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${c1Token}`)
      .send({
        reportId: foundId,
        description: "Left my AirPods after morning lecture.",
        identifyingDetails: "Engraved with C1",
      });
    const c1Id = c1Res.body.data.id as string;

    const withdrawRes = await request(app)
      .patch(`/api/v1/claims/${c1Id}/withdraw`)
      .set("Authorization", `Bearer ${c1Token}`);
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.data.status).toBe("WITHDRAWN");

    // Cannot withdraw again
    const withdrawAgain = await request(app)
      .patch(`/api/v1/claims/${c1Id}/withdraw`)
      .set("Authorization", `Bearer ${c1Token}`);
    expect(withdrawAgain.status).toBe(400);

    // C2 submits and owner rejects -> FOUND report stays OPEN
    const c2Res = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${c2Token}`)
      .send({
        reportId: foundId,
        description: "Lost AirPods in engineering building.",
        identifyingDetails: "Blue silicone sleeve",
      });
    const c2Id = c2Res.body.data.id as string;

    // Claimant cannot approve their own claim
    const selfApprove = await request(app)
      .patch(`/api/v1/claims/${c2Id}/decision`)
      .set("Authorization", `Bearer ${c2Token}`)
      .send({ decision: "APPROVED" });
    expect(selfApprove.status).toBe(403);

    const rejectRes = await request(app)
      .patch(`/api/v1/claims/${c2Id}/decision`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ decision: "REJECTED", reviewerNotes: "No blue sleeve on this case." });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data.status).toBe("REJECTED");

    const stillOpen = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(stillOpen.body.data.status).toBe("OPEN");

    // C1 re-submits (allowed since previous was WITHDRAWN) and C3 submits -> concurrent approval test!
    const c1NewRes = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${c1Token}`)
      .send({
        reportId: foundId,
        description: "Confirmed I lost these in Room 101.",
        identifyingDetails: "Scratch on hinge + serial ending 44X",
      });
    const c1NewId = c1NewRes.body.data.id as string;

    const c3Res = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${c3Token}`)
      .send({
        reportId: foundId,
        description: "Think these might be mine from yesterday.",
        identifyingDetails: "Standard white case",
      });
    const c3Id = c3Res.body.data.id as string;

    // Concurrent approval race: exactly 1 succeeds (200), 1 fails (400)
    const [decA, decB] = await Promise.all([
      request(app)
        .patch(`/api/v1/claims/${c1NewId}/decision`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ decision: "APPROVED", reviewerNotes: "Serial matched." }),
      request(app)
        .patch(`/api/v1/claims/${c3Id}/decision`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ decision: "APPROVED" }),
    ]);

    const decisionStatuses = [decA.status, decB.status].sort((a, b) => a - b);
    expect(decisionStatuses).toEqual([200, 400]);

    // FOUND report is now PENDING_RETURN (awaiting handover) and competing claim is REJECTED
    const afterApproveReport = await request(app).get(`/api/v1/reports/${foundId}`);
    expect(afterApproveReport.body.data.status).toBe("PENDING_RETURN");

    const ownerClaimsList = await request(app)
      .get(`/api/v1/reports/${foundId}/claims`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(ownerClaimsList.status).toBe(200);
    const statuses = ownerClaimsList.body.data.map((c: { status: string }) => c.status);
    expect(statuses).toContain("APPROVED");
    expect(statuses.filter((s: string) => s === "APPROVED")).toHaveLength(1);

    // Cannot submit new claim against CLOSED FOUND report
    const closedClaim = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${c2Token}`)
      .send({
        reportId: foundId,
        description: "Trying to claim after closed",
        identifyingDetails: "Any mark",
      });
    expect(closedClaim.status).toBe(400);
  });
});
