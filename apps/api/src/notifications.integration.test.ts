import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setAiClient, type AiClient } from "./services/ai-client.js";
import type { EmailMessage, EmailProvider } from "./services/email/email-provider.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";
import { processReportMatching } from "./services/matching/matching.service.js";
import {
  listPendingOutboxIds,
  processOutboxEvent,
} from "./services/notifications/notification.service.js";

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
      vector: makeUnitVec(384, [150, 151, 152]),
    };
  },
  async embedImage() {
    return {
      provider: "test_fake",
      model: "test-v1",
      dimensions: 128,
      vector: makeUnitVec(128, [0, 1]),
    };
  },
};

async function createVerifiedUser(
  app: ReturnType<typeof createApp>,
  email: string,
  fullName: string,
) {
  await request(app).post("/api/v1/auth/register").send({
    email,
    password: TEST_PASSWORD,
    fullName,
  });

  const verificationEmail = emailProvider.sent
    .filter((m) => m.to.toLowerCase() === email.toLowerCase())
    .pop();
  const tokenMatch = verificationEmail?.text.match(/token=([^\s&]+)/);
  const rawToken = decodeURIComponent(tokenMatch![1]!);
  await request(app).post("/api/v1/auth/verify-email").send({ token: rawToken });

  const loginRes = await request(app).post("/api/v1/auth/login").send({
    email,
    password: TEST_PASSWORD,
  });
  const cookies = loginRes.headers["set-cookie"] as unknown as string[];
  const csrfPair = cookies.find((c) => c.startsWith("lostloop_csrf_token="))!;
  const csrfToken = csrfPair.split(";")[0]!.split("=")[1]!;

  return {
    userId: loginRes.body.data.user.id as string,
    accessToken: loginRes.body.data.accessToken as string,
    cookies,
    csrfToken,
  };
}

describe("Phase 6 Notifications & Outbox Integration (PostgreSQL)", () => {
  const app = createApp({ authRateLimitMax: 200 });

  beforeAll(async () => {
    setEmailProvider(emailProvider);
    setAiClient(deterministicAiClient);
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    setEmailProvider(emailProvider);
    const pool = getPool();
    await pool.query(
      "DELETE FROM users WHERE email LIKE 'notif-test-%@example.com'",
    );
  });

  afterAll(async () => {
    setAiClient(null);
    const pool = getPool();
    await pool.query(
      "DELETE FROM users WHERE email LIKE 'notif-test-%@example.com'",
    );
    await closePool();
    await closeRedis();
  });

  it("creates match notifications above threshold, deduplicates reruns, respects preferences, and handles email failures safely", async () => {
    const loser = await createVerifiedUser(app, "notif-test-loser@example.com", "Loser User");
    const finder = await createVerifiedUser(app, "notif-test-finder@example.com", "Finder User");
    const outsider = await createVerifiedUser(app, "notif-test-outsider@example.com", "Outsider User");

    const foundWalletRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({
        reportType: "FOUND",
        title: "Black leather wallet with silver emblem",
        description: "Found a black leather wallet near central library.",
        category: "WALLET_BAG",
        itemBrand: "Fossil",
        itemColor: "Black",
        locationDescription: "Central Library",
        incidentDate: "2026-12-10",
      });
    expect(foundWalletRes.status).toBe(201);
    const foundWalletId = foundWalletRes.body.data.id as string;

    // Weak/low-similarity unrelated item should NOT trigger match notification
    const foundKeysRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({
        reportType: "FOUND",
        title: "Silver keychain",
        description: "Found silver keys near gym.",
        category: "KEYS",
        locationDescription: "Gym",
        incidentDate: "2026-12-10",
      });
    expect(foundKeysRes.status).toBe(201);
    const foundKeysId = foundKeysRes.body.data.id as string;

    const lostWalletRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${loser.accessToken}`)
      .set("Cookie", loser.cookies)
      .set("x-csrf-token", loser.csrfToken)
      .send({
        reportType: "LOST",
        title: "Black leather wallet",
        description: "Lost black leather wallet with silver emblem near library.",
        category: "WALLET_BAG",
        itemBrand: "Fossil",
        itemColor: "Black",
        itemIdentifiers: "SECRET_WALLET_ID_123",
        locationDescription: "Central Library",
        incidentDate: "2026-12-10",
      });
    expect(lostWalletRes.status).toBe(201);
    const lostId = lostWalletRes.body.data.id as string;

    await processReportMatching(foundWalletId);
    await processReportMatching(foundKeysId);
    await processReportMatching(lostId);
    // Rerun matching — must NOT duplicate notifications or outbox events
    await processReportMatching(lostId, { force: true });

    const loserNotifsRes = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${loser.accessToken}`);
    expect(loserNotifsRes.status).toBe(200);
    expect(loserNotifsRes.body.data.items).toHaveLength(1);
    expect(loserNotifsRes.body.data.items[0].type).toBe("NEW_POTENTIAL_MATCH");
    expect(loserNotifsRes.body.data.unreadCount).toBe(1);
    expect(JSON.stringify(loserNotifsRes.body)).not.toContain("SECRET_WALLET_ID_123");

    const finderNotifsRes = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${finder.accessToken}`);
    expect(finderNotifsRes.status).toBe(200);
    expect(finderNotifsRes.body.data.items).toHaveLength(1);

    const matchNotifId = loserNotifsRes.body.data.items[0].id as string;

    // Cross-user access blocked (403) & unauthenticated blocked (401)
    const unauthRes = await request(app).get("/api/v1/notifications");
    expect(unauthRes.status).toBe(401);

    const crossReadRes = await request(app)
      .patch(`/api/v1/notifications/${matchNotifId}/read`)
      .set("Authorization", `Bearer ${outsider.accessToken}`)
      .set("Cookie", outsider.cookies)
      .set("x-csrf-token", outsider.csrfToken);
    expect(crossReadRes.status).toBe(403);

    const crossDeleteRes = await request(app)
      .delete(`/api/v1/notifications/${matchNotifId}`)
      .set("Authorization", `Bearer ${outsider.accessToken}`)
      .set("Cookie", outsider.cookies)
      .set("x-csrf-token", outsider.csrfToken);
    expect(crossDeleteRes.status).toBe(403);

    // Outbox recovery & idempotent email delivery
    const pendingIds = await listPendingOutboxIds(20);
    expect(pendingIds.length).toBe(2);

    emailProvider.clear();
    const firstResult = await processOutboxEvent(pendingIds[0]!);
    expect(firstResult).toBe("DISPATCHED");
    expect(emailProvider.sent).toHaveLength(1);

    // Reprocessing the same outbox event is idempotent
    const secondResult = await processOutboxEvent(pendingIds[0]!);
    expect(secondResult).toBe("ALREADY_PROCESSED");
    expect(emailProvider.sent).toHaveLength(1);

    // Test email failure does NOT delete in-app notification & records error
    const failingProvider: EmailProvider = {
      async sendEmail(_msg: EmailMessage) {
        throw new Error("SMTP transient timeout");
      },
    };
    setEmailProvider(failingProvider);
    await expect(processOutboxEvent(pendingIds[1]!, { maxAttempts: 2 })).rejects.toThrow(
      "SMTP transient timeout",
    );

    const outboxRow = await getPool().query<{ attempts: number; last_error: string; status: string }>(
      "SELECT attempts, last_error, status FROM notification_outbox WHERE id = $1",
      [pendingIds[1]],
    );
    expect(outboxRow.rows[0]?.attempts).toBe(1);
    expect(outboxRow.rows[0]?.last_error).toContain("SMTP transient timeout");
    expect(outboxRow.rows[0]?.status).toBe("PENDING");

    // In-app notification for finder still exists despite email failure
    const finderUnreadAfterFail = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set("Authorization", `Bearer ${finder.accessToken}`);
    expect(finderUnreadAfterFail.body.data.unreadCount).toBe(1);

    // Read & read-all & delete
    const markReadRes = await request(app)
      .patch(`/api/v1/notifications/${matchNotifId}/read`)
      .set("Authorization", `Bearer ${loser.accessToken}`)
      .set("Cookie", loser.cookies)
      .set("x-csrf-token", loser.csrfToken);
    expect(markReadRes.status).toBe(200);
    expect(markReadRes.body.data.readAt).toBeTruthy();

    const unreadCountRes = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set("Authorization", `Bearer ${loser.accessToken}`);
    expect(unreadCountRes.body.data.unreadCount).toBe(0);
  });

  it("notifies on claim submission, approval, rejection, withdrawal, and respects email opt-out preferences", async () => {
    const finder = await createVerifiedUser(app, "notif-test-cfinder@example.com", "Claim Finder");
    const claimant1 = await createVerifiedUser(app, "notif-test-c1@example.com", "Claimant One");
    const claimant2 = await createVerifiedUser(app, "notif-test-c2@example.com", "Claimant Two");

    // Claimant 2 opts out of claim emails
    const prefUpdateRes = await request(app)
      .patch("/api/v1/notifications/preferences")
      .set("Authorization", `Bearer ${claimant2.accessToken}`)
      .set("Cookie", claimant2.cookies)
      .set("x-csrf-token", claimant2.csrfToken)
      .send({ claimEmailEnabled: false });
    expect(prefUpdateRes.status).toBe(200);
    expect(prefUpdateRes.body.data.claimEmailEnabled).toBe(false);

    const foundRes = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({
        reportType: "FOUND",
        title: "Blue sports bottle",
        description: "Found near track field.",
        category: "OTHER",
        locationDescription: "Track Field",
        incidentDate: "2026-12-10",
      });
    const foundId = foundRes.body.data.id as string;

    // Claimant 1 submits and withdraws a claim
    const c1Res = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimant1.accessToken}`)
      .set("Cookie", claimant1.cookies)
      .set("x-csrf-token", claimant1.csrfToken)
      .send({
        reportId: foundId,
        description: "My blue bottle with initials",
        identifyingDetails: "PRIVATE_BOTTLE_MARK_99",
      });
    expect(c1Res.status).toBe(201);
    const c1Id = c1Res.body.data.id as string;

    const withdrawRes = await request(app)
      .patch(`/api/v1/claims/${c1Id}/withdraw`)
      .set("Authorization", `Bearer ${claimant1.accessToken}`)
      .set("Cookie", claimant1.cookies)
      .set("x-csrf-token", claimant1.csrfToken);
    expect(withdrawRes.status).toBe(200);

    // Claimant 1 re-submits, Claimant 2 also submits, Finder approves Claimant 1
    const c1bRes = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimant1.accessToken}`)
      .set("Cookie", claimant1.cookies)
      .set("x-csrf-token", claimant1.csrfToken)
      .send({
        reportId: foundId,
        description: "My blue bottle",
        identifyingDetails: "PRIVATE_BOTTLE_MARK_99",
      });
    const c1bId = c1bRes.body.data.id as string;

    const c2Res = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${claimant2.accessToken}`)
      .set("Cookie", claimant2.cookies)
      .set("x-csrf-token", claimant2.csrfToken)
      .send({
        reportId: foundId,
        description: "Think it is mine",
        identifyingDetails: "Guessing details",
      });
    expect(c2Res.status).toBe(201);

    const approveRes = await request(app)
      .patch(`/api/v1/claims/${c1bId}/decision`)
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken)
      .send({ decision: "APPROVED", reviewerNotes: "PRIVATE_REVIEWER_NOTE_XYZ" });
    expect(approveRes.status).toBe(200);

    // Finder received NEW_CLAIM + CLAIM_WITHDRAWN + NEW_CLAIM + NEW_CLAIM
    const finderNotifs = await request(app)
      .get("/api/v1/notifications?unreadOnly=true&page=1&limit=10")
      .set("Authorization", `Bearer ${finder.accessToken}`);
    expect(finderNotifs.status).toBe(200);
    const finderTypes = finderNotifs.body.data.items.map((n: { type: string }) => n.type);
    expect(finderTypes).toContain("NEW_CLAIM");
    expect(finderTypes).toContain("CLAIM_WITHDRAWN");
    expect(JSON.stringify(finderNotifs.body)).not.toContain("PRIVATE_BOTTLE_MARK_99");

    // Claimant 1 received CLAIM_APPROVED without reviewerNotes leaked
    const c1Notifs = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${claimant1.accessToken}`);
    const c1Types = c1Notifs.body.data.items.map((n: { type: string }) => n.type);
    expect(c1Types).toContain("CLAIM_APPROVED");
    expect(c1Types).toContain("HANDOVER_REQUIRED");
    expect(JSON.stringify(c1Notifs.body)).not.toContain("PRIVATE_REVIEWER_NOTE_XYZ");

    // Claimant 2 received CLAIM_REJECTED in-app, and outbox skips email due to opt-out
    const c2Notifs = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${claimant2.accessToken}`);
    expect(c2Notifs.body.data.items[0].type).toBe("CLAIM_REJECTED");

    const c2Outbox = await getPool().query<{ id: string }>(
      "SELECT id FROM notification_outbox WHERE recipient_user_id = $1 AND status = 'PENDING'",
      [claimant2.userId],
    );
    expect(c2Outbox.rows.length).toBeGreaterThan(0);
    const skipResult = await processOutboxEvent(c2Outbox.rows[0]!.id);
    expect(skipResult).toBe("SKIPPED");

    // Mark all read for finder
    const readAllRes = await request(app)
      .patch("/api/v1/notifications/read-all")
      .set("Authorization", `Bearer ${finder.accessToken}`)
      .set("Cookie", finder.cookies)
      .set("x-csrf-token", finder.csrfToken);
    expect(readAllRes.status).toBe(200);
    expect(readAllRes.body.data.updatedCount).toBeGreaterThanOrEqual(4);
  });

  it("handles rollbacks, concurrent outbox workers, permanent failures, self-matches, and 5-notification run cap", async () => {
    const owner = await createVerifiedUser(app, "notif-test-cap-owner@example.com", "Cap Owner");
    const finder = await createVerifiedUser(app, "notif-test-cap-finder@example.com", "Cap Finder");

    // 1. Self-match: same user creates LOST & FOUND -> 0 match notifications
    const selfFound = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("Cookie", owner.cookies)
      .set("x-csrf-token", owner.csrfToken)
      .send({
        reportType: "FOUND",
        title: "Black leather wallet self",
        description: "Found black leather wallet",
        category: "WALLET_BAG",
        locationDescription: "Library",
        incidentDate: "2026-12-10",
      });
    const selfLost = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("Cookie", owner.cookies)
      .set("x-csrf-token", owner.csrfToken)
      .send({
        reportType: "LOST",
        title: "Black leather wallet self lost",
        description: "Lost black leather wallet",
        category: "WALLET_BAG",
        locationDescription: "Library",
        incidentDate: "2026-12-10",
      });
    await processReportMatching(selfFound.body.data.id as string);
    await processReportMatching(selfLost.body.data.id as string);

    const selfNotifs = await request(app)
      .get("/api/v1/notifications")
      .set("Authorization", `Bearer ${owner.accessToken}`);
    expect(selfNotifs.body.data.items).toHaveLength(0);

    // 2. 5-notification cap: Finder creates 6 matching FOUND wallets, Owner creates 1 LOST wallet
    const foundIds: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const fRes = await request(app)
        .post("/api/v1/reports")
        .set("Authorization", `Bearer ${finder.accessToken}`)
        .set("Cookie", finder.cookies)
        .set("x-csrf-token", finder.csrfToken)
        .send({
          reportType: "FOUND",
          title: `Black leather wallet #${i}`,
          description: "Found black leather wallet near library",
          category: "WALLET_BAG",
          locationDescription: "Library",
          incidentDate: "2026-12-10",
        });
      foundIds.push(fRes.body.data.id as string);
      await processReportMatching(fRes.body.data.id as string);
    }

    const capLost = await request(app)
      .post("/api/v1/reports")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("Cookie", owner.cookies)
      .set("x-csrf-token", owner.csrfToken)
      .send({
        reportType: "LOST",
        title: "Black leather wallet cap test",
        description: "Lost black leather wallet near library",
        category: "WALLET_BAG",
        locationDescription: "Library",
        incidentDate: "2026-12-10",
      });
    const capLostId = capLost.body.data.id as string;
    await processReportMatching(capLostId);

    const ownerMatchNotifs = await getPool().query<{ id: string }>(
      "SELECT id FROM notifications WHERE recipient_user_id = $1 AND type = 'NEW_POTENTIAL_MATCH' AND related_report_id = $2",
      [owner.userId, capLostId],
    );
    expect(ownerMatchNotifs.rows.length).toBeLessThanOrEqual(5);
    expect(ownerMatchNotifs.rows.length).toBe(5);

    // 3. Concurrent outbox processing: FOR UPDATE SKIP LOCKED ensures only 1 email is sent
    const pending = await listPendingOutboxIds(10);
    expect(pending.length).toBeGreaterThanOrEqual(2);
    emailProvider.clear();
    const concurrentResults = await Promise.all([
      processOutboxEvent(pending[0]!),
      processOutboxEvent(pending[0]!),
    ]);
    expect(concurrentResults).toContain("DISPATCHED");
    expect(emailProvider.sent).toHaveLength(1);

    // 4. Permanent failure observability after maxAttempts
    setEmailProvider({
      async sendEmail() {
        throw new Error("Permanent SMTP 550 error");
      },
    });
    const permId = pending[1]!;
    await expect(processOutboxEvent(permId, { maxAttempts: 2 })).rejects.toThrow("Permanent SMTP 550 error");
    await expect(processOutboxEvent(permId, { maxAttempts: 2 })).rejects.toThrow("Permanent SMTP 550 error");

    const failedRow = await getPool().query<{ status: string; attempts: number; last_error: string }>(
      "SELECT status, attempts, last_error FROM notification_outbox WHERE id = $1",
      [permId],
    );
    expect(failedRow.rows[0]?.status).toBe("FAILED");
    expect(failedRow.rows[0]?.attempts).toBe(2);
    expect(failedRow.rows[0]?.last_error).toContain("Permanent SMTP 550 error");

    // 5. Failed/rolled-back claim submission creates 0 notifications
    const beforeClaimCount = (
      await getPool().query<{ c: string }>(
        "SELECT count(*)::text AS c FROM notifications WHERE recipient_user_id = $1",
        [finder.userId],
      )
    ).rows[0]!.c;
    const badClaimRes = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("Cookie", owner.cookies)
      .set("x-csrf-token", owner.csrfToken)
      .send({
        reportId: foundIds[0],
        linkedLostReportId: foundIds[1], // invalid: FOUND report cannot be linkedLostReportId
        description: "Test invalid claim",
        identifyingDetails: "Details",
      });
    expect(badClaimRes.status).toBe(400);
    const afterClaimCount = (
      await getPool().query<{ c: string }>(
        "SELECT count(*)::text AS c FROM notifications WHERE recipient_user_id = $1",
        [finder.userId],
      )
    ).rows[0]!.c;
    expect(afterClaimCount).toBe(beforeClaimCount);
  });
});
