import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";
const RUN_ID = Date.now().toString(36);

async function createVerifiedUser(
  app: ReturnType<typeof createApp>,
  email: string,
  fullName: string,
  role: "USER" | "MODERATOR" | "ADMIN" = "USER",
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

  if (role !== "USER") {
    await getPool().query("UPDATE users SET role = $1 WHERE email = $2", [
      role,
      email.toLowerCase(),
    ]);
  }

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

async function createReport(
  app: ReturnType<typeof createApp>,
  actor: { accessToken: string; cookies: string[]; csrfToken: string },
  overrides?: Partial<{
    reportType: "LOST" | "FOUND";
    title: string;
    description: string;
    category: string;
    locationDescription: string;
  }>,
) {
  const res = await request(app)
    .post("/api/v1/reports")
    .set("Authorization", `Bearer ${actor.accessToken}`)
    .set("Cookie", actor.cookies)
    .set("x-csrf-token", actor.csrfToken)
    .send({
      reportType: overrides?.reportType ?? "FOUND",
      title: overrides?.title ?? "Blue Campus Notebook",
      description:
        overrides?.description ??
        "Found a spiral blue notebook near the main library entrance.",
      category: overrides?.category ?? "BOOKS",
      locationDescription: overrides?.locationDescription ?? "Main Library",
      incidentDate: "2026-12-10",
    });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

describe("Phase 9 Admin Moderation, Trust & Operational Analytics Integration", () => {
  const app = createApp({ authRateLimitMax: 500 });

  beforeAll(async () => {
    setEmailProvider(emailProvider);
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    await getPool().query(
      "DELETE FROM suspicious_activity_alerts WHERE target_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM moderation_cases WHERE target_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com') OR reported_by_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM claims WHERE claimant_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM item_reports WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM users WHERE email LIKE 'admin-test-%@example.com' AND id NOT IN (SELECT actor_user_id FROM admin_audit_logs)",
    );
  });

  afterAll(async () => {
    await getPool().query(
      "DELETE FROM suspicious_activity_alerts WHERE target_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM moderation_cases WHERE target_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com') OR reported_by_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM claims WHERE claimant_user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM item_reports WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'admin-test-%@example.com')",
    );
    await getPool().query(
      "DELETE FROM users WHERE email LIKE 'admin-test-%@example.com' AND id NOT IN (SELECT actor_user_id FROM admin_audit_logs)",
    );
    await closePool();
    await closeRedis();
  });

  it("enforces RBAC: unauthenticated -> 401, USER -> 403, MODERATOR can moderate but not suspend users, ADMIN can suspend/reinstate", async () => {
    const user = await createVerifiedUser(app, `admin-test-${RUN_ID}-user@example.com`, "Regular User", "USER");
    const mod = await createVerifiedUser(app, `admin-test-${RUN_ID}-mod@example.com`, "Mod User", "MODERATOR");
    const admin = await createVerifiedUser(app, `admin-test-${RUN_ID}-admin@example.com`, "Admin User", "ADMIN");

    const unauth = await request(app).get("/api/v1/admin/analytics");
    expect(unauth.status).toBe(401);

    const userForbidden = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${user.accessToken}`);
    expect(userForbidden.status).toBe(403);

    const modAnalytics = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(modAnalytics.status).toBe(200);

    // MODERATOR cannot suspend or reinstate users
    const modSuspendForbidden = await request(app)
      .patch(`/api/v1/admin/users/${user.userId}/status`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ action: "SUSPEND", reason: "Policy violation test" });
    expect(modSuspendForbidden.status).toBe(403);

    // ADMIN can suspend user -> revokes sessions & blocks requireAuth immediately
    const suspendRes = await request(app)
      .patch(`/api/v1/admin/users/${user.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .set("Cookie", admin.cookies)
      .set("x-csrf-token", admin.csrfToken)
      .send({
        action: "SUSPEND",
        reason: "Confirmed policy violation during review",
        suspendedUntil: new Date(Date.now() + 86400000).toISOString(),
      });
    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.data.isActive).toBe(false);
    expect(suspendRes.body.data.suspensionReason).toBe("Confirmed policy violation during review");

    const blockedMe = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${user.accessToken}`);
    expect(blockedMe.status).toBe(401);

    // ADMIN can reinstate user
    const reinstateRes = await request(app)
      .patch(`/api/v1/admin/users/${user.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .set("Cookie", admin.cookies)
      .set("x-csrf-token", admin.csrfToken)
      .send({
        action: "REINSTATE",
        reason: "Suspension period completed and verified",
      });
    expect(reinstateRes.status).toBe(200);
    expect(reinstateRes.body.data.isActive).toBe(true);
  });

  it("supports user flagging, report moderation visibility, queue transitions, and immutable audit logs", async () => {
    const owner = await createVerifiedUser(app, `admin-test-${RUN_ID}-owner@example.com`, "Owner");
    const reporter = await createVerifiedUser(app, `admin-test-${RUN_ID}-reporter@example.com`, "Reporter");
    const mod = await createVerifiedUser(app, `admin-test-${RUN_ID}-mod2@example.com`, "Mod Two", "MODERATOR");

    const reportId = await createReport(app, owner, { title: "Flagged Campus Watch" });

    // Owner cannot flag their own report
    const selfFlag = await request(app)
      .post(`/api/v1/reports/${reportId}/flag`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .set("Cookie", owner.cookies)
      .set("x-csrf-token", owner.csrfToken)
      .send({ reason: "Testing self flag rejection" });
    expect(selfFlag.status).toBe(400);

    // Reporter flags report
    const flagRes = await request(app)
      .post(`/api/v1/reports/${reportId}/flag`)
      .set("Authorization", `Bearer ${reporter.accessToken}`)
      .set("Cookie", reporter.cookies)
      .set("x-csrf-token", reporter.csrfToken)
      .send({ reason: "Suspicious duplicate listing with misleading contact details" });
    expect(flagRes.status).toBe(201);
    const caseId = flagRes.body.data.id as string;

    // Duplicate open flag by same reporter -> 409
    const dupFlag = await request(app)
      .post(`/api/v1/reports/${reportId}/flag`)
      .set("Authorization", `Bearer ${reporter.accessToken}`)
      .set("Cookie", reporter.cookies)
      .set("x-csrf-token", reporter.csrfToken)
      .send({ reason: "Flagging again" });
    expect(dupFlag.status).toBe(409);

    // Moderation queue case lifecycle: OPEN -> IN_REVIEW -> RESOLVED, and invalid transition rejected
    const inReview = await request(app)
      .patch(`/api/v1/admin/moderation-queue/${caseId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ status: "IN_REVIEW", notes: "Reviewing reporter evidence" });
    expect(inReview.status).toBe(200);
    expect(inReview.body.data.status).toBe("IN_REVIEW");

    const resolved = await request(app)
      .patch(`/api/v1/admin/moderation-queue/${caseId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ status: "RESOLVED", notes: "Flagged case reviewed and resolved" });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe("RESOLVED");

    const invalidTransition = await request(app)
      .patch(`/api/v1/admin/moderation-queue/${caseId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ status: "DISMISSED", notes: "Cannot reopen or dismiss resolved case" });
    expect(invalidTransition.status).toBe(409);

    // Moderator hides the report -> excluded from public GET /reports and GET /reports/:id
    const hideRes = await request(app)
      .patch(`/api/v1/admin/reports/${reportId}/moderation`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ action: "HIDE", reason: "Hidden pending verification of ownership" });
    expect(hideRes.status).toBe(200);
    expect(hideRes.body.data.moderationStatus).toBe("HIDDEN");

    const publicList = await request(app).get("/api/v1/reports?q=Flagged+Campus+Watch");
    expect(publicList.status).toBe(200);
    expect(publicList.body.data.items.some((r: { id: string }) => r.id === reportId)).toBe(false);

    const publicDetail = await request(app).get(`/api/v1/reports/${reportId}`);
    expect(publicDetail.status).toBe(404);

    // Still accessible to moderator in /admin/reports/:id
    const adminDetail = await request(app)
      .get(`/api/v1/admin/reports/${reportId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.data.report.moderationStatus).toBe("HIDDEN");

    // Moderator restores report -> visible publicly again
    const restoreRes = await request(app)
      .patch(`/api/v1/admin/reports/${reportId}/moderation`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ action: "RESTORE", reason: "Owner clarified details" });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.data.moderationStatus).toBe("APPROVED");

    const publicAfterRestore = await request(app).get(`/api/v1/reports/${reportId}`);
    expect(publicAfterRestore.status).toBe(200);

    // Audit logs recorded & DB immutability trigger rejects UPDATE/DELETE
    const auditLogsRes = await request(app)
      .get(`/api/v1/admin/audit-logs?actorUserId=${mod.userId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(auditLogsRes.status).toBe(200);
    expect(auditLogsRes.body.data.items.length).toBeGreaterThanOrEqual(3);

    const logId = auditLogsRes.body.data.items[0].id as string;
    await expect(
      getPool().query("UPDATE admin_audit_logs SET reason = 'tampered' WHERE id = $1", [logId]),
    ).rejects.toThrow(/immutable/i);
  });

  it("detects all 6 suspicious activity rules without punishing normal users, deduplicates, and supports alert transitions", async () => {
    const mod = await createVerifiedUser(app, `admin-test-${RUN_ID}-mod3@example.com`, "Mod Three", "MODERATOR");
    const normalUser = await createVerifiedUser(app, `admin-test-${RUN_ID}-normal@example.com`, "Normal User");
    const spammer = await createVerifiedUser(app, `admin-test-${RUN_ID}-spammer@example.com`, "Spam User");
    const badClaimant = await createVerifiedUser(app, `admin-test-${RUN_ID}-claimant@example.com`, "Bad Claimant");
    const flagger1 = await createVerifiedUser(app, `admin-test-${RUN_ID}-flagger1@example.com`, "Flagger One");
    const flagger2 = await createVerifiedUser(app, `admin-test-${RUN_ID}-flagger2@example.com`, "Flagger Two");

    // Normal user creates 1 clean report
    await createReport(app, normalUser, { title: "Normal Clean Umbrella", description: "Black umbrella near science hall." });

    // Spammer triggers Rule 1 (3 identical titles), Rule 2 (5+ reports in 60 min), Rule 6 (suspicious phrase), Rule 5 (2+ distinct flaggers)
    let flaggedReportId = "";
    for (let i = 0; i < 5; i++) {
      const id = await createReport(app, spammer, {
        title: i < 3 ? "Duplicate Suspicious Laptop" : `Extra Burst Item ${i}`,
        description:
          i === 0
            ? "Please send reward first via wire transfer to claim."
            : "Standard description for burst test.",
      });
      if (i === 0) flaggedReportId = id;
    }

    for (const flagger of [flagger1, flagger2]) {
      const f = await request(app)
        .post(`/api/v1/reports/${flaggedReportId}/flag`)
        .set("Authorization", `Bearer ${flagger.accessToken}`)
        .set("Cookie", flagger.cookies)
        .set("x-csrf-token", flagger.csrfToken)
        .send({ reason: "Suspicious wire transfer request" });
      expect(f.status).toBe(201);
    }

    // Bad claimant triggers Rule 3 (3+ rejected claims) and Rule 4 (claims across 3+ distinct categories in 24h)
    const cats = ["ELECTRONICS", "KEYS", "WALLET_BAG"];
    for (const cat of cats) {
      const targetId = await createReport(app, normalUser, {
        reportType: "FOUND",
        title: `Found ${cat} item`,
        category: cat,
      });
      const claimRes = await request(app)
        .post("/api/v1/claims")
        .set("Authorization", `Bearer ${badClaimant.accessToken}`)
        .set("Cookie", badClaimant.cookies)
        .set("x-csrf-token", badClaimant.csrfToken)
        .send({
          reportId: targetId,
          description: "Claiming this item for test.",
          identifyingDetails: "Test identifying detail.",
        });
      expect(claimRes.status).toBe(201);

      const rejectRes = await request(app)
        .patch(`/api/v1/claims/${claimRes.body.data.id}/decision`)
        .set("Authorization", `Bearer ${normalUser.accessToken}`)
        .set("Cookie", normalUser.cookies)
        .set("x-csrf-token", normalUser.csrfToken)
        .send({
          decision: "REJECTED",
          reviewerNotes: "Details did not match.",
        });
      expect(rejectRes.status).toBe(200);
    }

    // Trigger suspicious activity scan
    const scan1 = await request(app)
      .post("/api/v1/admin/suspicious-activity/scan")
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken);
    expect(scan1.status).toBe(200);
    expect(scan1.body.data.scannedRules).toBe(6);
    expect(scan1.body.data.alertsCreated).toBeGreaterThanOrEqual(6);

    // Re-running scan immediately creates 0 duplicates
    const scan2 = await request(app)
      .post("/api/v1/admin/suspicious-activity/scan")
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken);
    expect(scan2.status).toBe(200);
    expect(scan2.body.data.alertsCreated).toBe(0);

    // Verify all 6 rule codes surfaced & normalUser is NOT targeted or auto-suspended
    const alertsRes = await request(app)
      .get("/api/v1/admin/suspicious-activity?limit=50")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(alertsRes.status).toBe(200);
    const rules = new Set(alertsRes.body.data.items.map((a: { ruleCode: string }) => a.ruleCode));
    expect(rules.has("DUPLICATE_REPORT_FLOOD")).toBe(true);
    expect(rules.has("BURST_REPORT_CREATION")).toBe(true);
    expect(rules.has("EXCESSIVE_REJECTED_CLAIMS")).toBe(true);
    expect(rules.has("UNRELATED_MULTI_CATEGORY_CLAIMS")).toBe(true);
    expect(rules.has("REPEATED_USER_FLAGS")).toBe(true);
    expect(rules.has("MANIPULATED_OR_MISLEADING_REPORT")).toBe(true);

    const normalAlerts = alertsRes.body.data.items.filter(
      (a: { targetUserId: string | null }) => a.targetUserId === normalUser.userId,
    );
    expect(normalAlerts).toHaveLength(0);

    // Spammer was NOT auto-suspended without human review
    const spammerCheck = await request(app)
      .get(`/api/v1/admin/users/${spammer.userId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(spammerCheck.status).toBe(200);
    expect(spammerCheck.body.data.user.isActive).toBe(true);

    // Transition an alert OPEN -> UNDER_REVIEW -> DISMISSED
    const sampleAlertId = alertsRes.body.data.items[0].id as string;
    const reviewAlert = await request(app)
      .patch(`/api/v1/admin/suspicious-activity/${sampleAlertId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ status: "UNDER_REVIEW", notes: "Investigating evidence" });
    expect(reviewAlert.status).toBe(200);
    expect(reviewAlert.body.data.status).toBe("UNDER_REVIEW");

    const dismissAlert = await request(app)
      .patch(`/api/v1/admin/suspicious-activity/${sampleAlertId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({ status: "DISMISSED", notes: "Cleared after review" });
    expect(dismissAlert.status).toBe(200);
    expect(dismissAlert.body.data.status).toBe("DISMISSED");
  });

  it("computes real SQL analytics metrics and respects date range filtering", async () => {
    const mod = await createVerifiedUser(app, `admin-test-${RUN_ID}-mod4@example.com`, "Mod Four", "MODERATOR");
    const analytics = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(analytics.status).toBe(200);
    expect(analytics.body.data.users.totalRegistered).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(analytics.body.data.distributions.dailyReportTrends)).toBe(true);

    // Future date range returns zeroed time-scoped report/claim/handover counts
    const emptyRange = await request(app)
      .get("/api/v1/admin/analytics?from=2099-01-01&to=2099-01-31")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(emptyRange.status).toBe(200);
    expect(emptyRange.body.data.reports.totalLost).toBe(0);
    expect(emptyRange.body.data.reports.totalFound).toBe(0);
    expect(emptyRange.body.data.claims.totalSubmitted).toBe(0);
    expect(emptyRange.body.data.reunifications.resolvedHandoversCount).toBe(0);
  });
});
