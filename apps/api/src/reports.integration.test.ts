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
import { setStorageProvider } from "./services/storage/index.js";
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

async function createVerifiedUserAndLogin(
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

describe("Phase 3 Lost & Found Reporting Integration (PostgreSQL + Storage)", () => {
  const app = createApp({ authRateLimitMax: 200 });
  let tempUploadDir: string;

  beforeAll(async () => {
    tempUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), "lostloop-test-uploads-"));
    setEmailProvider(emailProvider);
    setStorageProvider(new LocalStorageProvider(tempUploadDir));
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    await getPool().query("DELETE FROM users WHERE email LIKE '%@lostloop-reports.local'");
  });

  afterAll(async () => {
    await getPool().query("DELETE FROM users WHERE email LIKE '%@lostloop-reports.local'");
    await fs.rm(tempUploadDir, { recursive: true, force: true });
    setStorageProvider(null);
    await Promise.all([closePool(), closeRedis()]);
  });

  it("validates report creation inputs and enforces authentication", async () => {
    const unauth = await request(app).post("/api/v1/reports").send({
      reportType: "LOST",
      title: "Lost Keys",
      description: "Silver keychain near library",
      category: "KEYS",
      locationDescription: "Library",
      incidentDate: "2026-12-10",
    });
    expect(unauth.status).toBe(401);

    const token = await createVerifiedUserAndLogin(
      app,
      "validate@lostloop-reports.local",
      "Validator",
    );

    const badType = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${token}`)
      .send({
        reportType: "STOLEN",
        title: "Lost Keys",
        description: "Silver keychain near library",
        category: "KEYS",
        locationDescription: "Library",
        incidentDate: "2026-12-10",
      });
    expect(badType.status).toBe(400);

    const badCategory = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${token}`)
      .send({
        reportType: "LOST",
        title: "Lost Keys",
        description: "Silver keychain near library",
        category: "VEHICLES",
        locationDescription: "Library",
        incidentDate: "2026-12-10",
      });
    expect(badCategory.status).toBe(400);

    const badDate = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${token}`)
      .send({
        reportType: "LOST",
        title: "Lost Keys",
        description: "Silver keychain near library",
        category: "KEYS",
        locationDescription: "Library",
        incidentDate: "2099-01-01",
      });
    expect(badDate.status).toBe(400);
  });

  it("executes full LOST & FOUND workflow, image upload/validation, search, ownership, status, and cleanup", async () => {
    const ownerToken = await createVerifiedUserAndLogin(
      app,
      "owner@lostloop-reports.local",
      "Owner User",
    );
    const otherToken = await createVerifiedUserAndLogin(
      app,
      "other@lostloop-reports.local",
      "Other User",
    );

    // 1. Create LOST report with private identifiers
    const lostRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        reportType: "LOST",
        title: "Matte Black ThinkPad Laptop",
        description: "Lost in engineering atrium near vending machines",
        category: "ELECTRONICS",
        itemBrand: "Lenovo",
        itemColor: "Black",
        itemIdentifiers: "Serial SN-998877-SECRET",
        locationDescription: "Engineering Atrium",
        approximateLat: 21.1458,
        approximateLng: 79.0882,
        incidentDate: "2026-12-15",
      });
    expect(lostRes.status).toBe(201);
    const lostId = lostRes.body.data.id as string;
    expect(lostRes.body.data.itemIdentifiers).toBe("Serial SN-998877-SECRET");

    // 2. Create FOUND report
    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${otherToken}`)
      .send({
        reportType: "FOUND",
        title: "Blue Hydroflask Bottle",
        description: "Found outside main cafeteria benches",
        category: "OTHER",
        itemColor: "Blue",
        locationDescription: "Main Cafeteria",
        incidentDate: "2026-12-16",
      });
    expect(foundRes.status).toBe(201);

    // 3. Reject spoofed non-image file upload (executable/text pretending to be PNG)
    const spoofedRes = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .attach("images", Buffer.from("#!/bin/sh\necho pwned"), {
        filename: "evil.png",
        contentType: "image/png",
      });
    expect(spoofedRes.status).toBe(400);
    expect(spoofedRes.body.error.code).toBe("INVALID_IMAGE_FILE");

    // 4. Reject image upload by non-owner
    const unauthUpload = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${otherToken}`)
      .attach("images", TINY_PNG, { filename: "laptop.png", contentType: "image/png" });
    expect(unauthUpload.status).toBe(403);

    // 5. Upload valid PNG image as owner
    const uploadRes = await request(app)
      .post(`/api/v1/reports/${lostId}/images`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .attach("images", TINY_PNG, { filename: "laptop.png", contentType: "image/png" });
    expect(uploadRes.status).toBe(201);
    expect(uploadRes.body.data).toHaveLength(1);
    const imageId = uploadRes.body.data[0].id as string;

    // 6. Retrieve image safely
    const imgGetRes = await request(app).get(`/api/v1/reports/${lostId}/images/${imageId}`);
    expect(imgGetRes.status).toBe(200);
    expect(imgGetRes.headers["content-type"]).toBe("image/png");
    expect(imgGetRes.headers["x-content-type-options"]).toBe("nosniff");

    // 7. Public listing excludes private identifiers and supports search/filter/pagination
    const listRes = await request(app).get("/api/v1/reports?q=ThinkPad&reportType=LOST&page=1&limit=10");
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.items[0].itemIdentifiers).toBeUndefined();
    expect(listRes.body.data.items[0].userId).toBeUndefined();
    expect(listRes.body.data.pagination.total).toBe(1);

    // 8. Public detail excludes private identifiers for visitors/other users, includes for owner
    const publicDetail = await request(app).get(`/api/v1/reports/${lostId}`);
    expect(publicDetail.status).toBe(200);
    expect(publicDetail.body.data.itemIdentifiers).toBeUndefined();

    const otherDetail = await request(app)
      .get(`/api/v1/reports/${lostId}`)
      .set("Authorization", `Bearer ${otherToken}`);
    expect(otherDetail.status).toBe(200);
    expect(otherDetail.body.data.itemIdentifiers).toBeUndefined();

    const ownerDetail = await request(app)
      .get(`/api/v1/reports/${lostId}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(ownerDetail.status).toBe(200);
    expect(ownerDetail.body.data.itemIdentifiers).toBe("Serial SN-998877-SECRET");

    // 9. Non-owner cannot edit, close, or delete
    const unauthEdit = await request(app)
      .patch(`/api/v1/reports/${lostId}`)
      .set("Authorization", `Bearer ${otherToken}`)
      .send({ title: "Hijacked Title" });
    expect(unauthEdit.status).toBe(403);

    const unauthDelete = await request(app)
      .delete(`/api/v1/reports/${lostId}`)
      .set("Authorization", `Bearer ${otherToken}`);
    expect(unauthDelete.status).toBe(403);

    // 10. Owner edits, closes, reopens, and views /reports/mine
    const editRes = await request(app)
      .patch(`/api/v1/reports/${lostId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ title: "Matte Black ThinkPad X1 Carbon" });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.title).toBe("Matte Black ThinkPad X1 Carbon");

    const closeRes = await request(app)
      .patch(`/api/v1/reports/${lostId}/status`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ status: "CLOSED" });
    expect(closeRes.status).toBe(200);
    expect(closeRes.body.data.status).toBe("CLOSED");

    const reopenRes = await request(app)
      .patch(`/api/v1/reports/${lostId}/status`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ status: "OPEN" });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.data.status).toBe("OPEN");

    const mineRes = await request(app)
      .get("/api/v1/reports/mine")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(mineRes.status).toBe(200);
    expect(mineRes.body.data).toHaveLength(1);

    // 11. Owner deletes report -> image rows and local files cleaned up
    const delRes = await request(app)
      .delete(`/api/v1/reports/${lostId}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(delRes.status).toBe(200);

    const afterDeleteDetail = await request(app).get(`/api/v1/reports/${lostId}`);
    expect(afterDeleteDetail.status).toBe(404);

    const afterDeleteImg = await request(app).get(`/api/v1/reports/${lostId}/images/${imageId}`);
    expect(afterDeleteImg.status).toBe(404);

    const remainingImgRows = await getPool().query(
      "SELECT id FROM report_images WHERE report_id = $1",
      [lostId],
    );
    expect(remainingImgRows.rows).toHaveLength(0);

    const remainingFiles = await fs.readdir(tempUploadDir);
    expect(remainingFiles).toHaveLength(0);
  });
});
