import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { flushPendingActivityUpdates } from "./middleware/auth.js";
import {
  drainPendingDetectionJobs,
  processNextDetectionJob,
  scheduleRecurringReconciliation,
} from "./services/admin/detection-queue.service.js";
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
    expect(suspendRes.body.data.isActive).toBe(true);
    expect(suspendRes.body.data.isSuspended).toBe(true);
    expect(suspendRes.body.data.isCurrentlySuspended).toBe(true);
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
    expect(reinstateRes.body.data.isSuspended).toBe(false);
    expect(reinstateRes.body.data.isCurrentlySuspended).toBe(false);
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
    expect(rules.has("BROAD_MULTI_CATEGORY_CLAIMS")).toBe(true);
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
  }, 15_000);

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

  it("automatically enqueues durable detection jobs on events, supports retries, stale-lock recovery, concurrency, and status observability", async () => {
    const mod = await createVerifiedUser(app, `admin-test-${RUN_ID}-auto-mod@example.com`, "Auto Mod", "MODERATOR");
    const u1 = await createVerifiedUser(app, `admin-test-${RUN_ID}-auto-u1@example.com`, "Auto User 1");
    const u2 = await createVerifiedUser(app, `admin-test-${RUN_ID}-auto-u2@example.com`, "Auto User 2");

    // 1. Report creation automatically inserts REPORT_CREATED job -> worker creates alert without manual /scan
    const repId = await createReport(app, u1, {
      title: "Found Keys",
      description: "Send reward first via gift card to claim.",
      category: "KEYS",
    });

    const jobCheck = await getPool().query<{ id: string; event_type: string; status: string }>(
      "SELECT id, event_type, status FROM detection_jobs WHERE target_report_id = $1",
      [repId],
    );
    expect(jobCheck.rows.length).toBeGreaterThanOrEqual(1);
    expect(jobCheck.rows[0]!.event_type).toBe("REPORT_CREATED");

    const processedCount = await drainPendingDetectionJobs("test-worker-1");
    expect(processedCount).toBeGreaterThanOrEqual(1);

    const autoAlerts = await request(app)
      .get(`/api/v1/admin/suspicious-activity?targetUserId=${u1.userId}`)
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(autoAlerts.status).toBe(200);
    expect(
      autoAlerts.body.data.items.some(
        (a: { ruleCode: string; targetReportId: string | null }) =>
          a.ruleCode === "MANIPULATED_OR_MISLEADING_REPORT" && a.targetReportId === repId,
      ),
    ).toBe(true);

    // 2. Unrelated users reporting identical common titles do NOT trigger DUPLICATE_REPORT_FLOOD
    await createReport(app, u1, { title: "Black Umbrella", category: "OTHER" });
    await createReport(app, u2, { title: "Black Umbrella", category: "OTHER" });
    await drainPendingDetectionJobs("test-worker-1");
    const dupCheck = await getPool().query(
      "SELECT id FROM suspicious_activity_alerts WHERE rule_code = 'DUPLICATE_REPORT_FLOOD' AND target_user_id IN ($1, $2)",
      [u1.userId, u2.userId],
    );
    expect(dupCheck.rows).toHaveLength(0);

    // 3. Concurrency safety: insert 1 job and run 2 concurrent workers -> only 1 processes it
    const cJobRes = await getPool().query<{ id: string }>(
      `INSERT INTO detection_jobs (event_type, rule_codes, dedupe_key)
       VALUES ('MANUAL_SCAN', ARRAY['MANIPULATED_OR_MISLEADING_REPORT']::text[], $1)
       RETURNING id`,
      [`concurrent-test-${RUN_ID}`],
    );
    const [w1, w2] = await Promise.all([
      processNextDetectionJob("concurrent-w1"),
      processNextDetectionJob("concurrent-w2"),
    ]);
    expect([w1, w2].filter(Boolean)).toHaveLength(1);
    const cJobAfter = await getPool().query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM detection_jobs WHERE id = $1",
      [cJobRes.rows[0]!.id],
    );
    expect(cJobAfter.rows[0]!.status).toBe("COMPLETED");
    expect(cJobAfter.rows[0]!.attempts).toBe(1);

    // 4. Retry & failure handling + stale lock recovery
    const failJobRes = await getPool().query<{ id: string }>(
      `INSERT INTO detection_jobs (event_type, rule_codes, max_attempts)
       VALUES ('MANUAL_SCAN', ARRAY['MANIPULATED_OR_MISLEADING_REPORT']::text[], 2)
       RETURNING id`,
    );
    await processNextDetectionJob("fail-w1", {
      runner: async () => {
        throw new Error("Simulated transient error");
      },
    });
    const retryRow = await getPool().query<{ status: string; attempts: number; last_error: string }>(
      "SELECT status, attempts, last_error FROM detection_jobs WHERE id = $1",
      [failJobRes.rows[0]!.id],
    );
    expect(retryRow.rows[0]!.status).toBe("PENDING");
    expect(retryRow.rows[0]!.attempts).toBe(1);
    expect(retryRow.rows[0]!.last_error).toContain("Simulated transient error");

    // Simulate stale PROCESSING lock -> recovered by worker
    await getPool().query(
      "UPDATE detection_jobs SET status = 'PROCESSING', locked_at = NOW() - INTERVAL '10 minutes', next_run_at = NOW() WHERE id = $1",
      [failJobRes.rows[0]!.id],
    );
    const recovered = await processNextDetectionJob("recovery-w2");
    expect(recovered).toBe(true);
    const recoveredRow = await getPool().query<{ status: string; attempts: number }>(
      "SELECT status, attempts FROM detection_jobs WHERE id = $1",
      [failJobRes.rows[0]!.id],
    );
    expect(recoveredRow.rows[0]!.status).toBe("COMPLETED");
    expect(recoveredRow.rows[0]!.attempts).toBe(2);

    // 5. Scheduled reconciliation deduplicates within same hour bucket
    const s1 = await scheduleRecurringReconciliation(`bucket-${RUN_ID}`);
    const s2 = await scheduleRecurringReconciliation(`bucket-${RUN_ID}`);
    expect(s1).toBeTruthy();
    expect(s2).toBeNull();
    await drainPendingDetectionJobs("test-worker-1");

    // 6. Worker status endpoint: 200 for MODERATOR, 403 for USER
    const statusOk = await request(app)
      .get("/api/v1/admin/suspicious-activity/status")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(statusOk.status).toBe(200);
    expect(statusOk.body.data.completedJobs).toBeGreaterThanOrEqual(1);

    const statusForbidden = await request(app)
      .get("/api/v1/admin/suspicious-activity/status")
      .set("Authorization", `Bearer ${u1.accessToken}`);
    expect(statusForbidden.status).toBe(403);
  });

  it("enforces active-user semantics, handover resolved_at attribution, UTC half-open boundaries, and security guards", async () => {
    const admin = await createVerifiedUser(app, `admin-test-${RUN_ID}-sec-admin@example.com`, "Sec Admin", "ADMIN");
    const admin2 = await createVerifiedUser(app, `admin-test-${RUN_ID}-sec-admin2@example.com`, "Sec Admin 2", "ADMIN");
    const mod = await createVerifiedUser(app, `admin-test-${RUN_ID}-sec-mod@example.com`, "Sec Mod", "MODERATOR");
    const regular = await createVerifiedUser(app, `admin-test-${RUN_ID}-sec-reg@example.com`, "Sec Regular", "USER");

    // 1. Security: ADMIN cannot suspend another ADMIN; CSRF required on mutations
    const suspendAdmin = await request(app)
      .patch(`/api/v1/admin/users/${admin2.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .set("Cookie", admin.cookies)
      .set("x-csrf-token", admin.csrfToken)
      .send({ action: "SUSPEND", reason: "Attempted admin suspend" });
    expect(suspendAdmin.status).toBe(403);

    const missingCsrf = await request(app)
      .patch(`/api/v1/admin/users/${regular.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ action: "SUSPEND", reason: "Missing CSRF check" });
    expect(missingCsrf.status).toBe(403);

    // 2. Active-user test: insert a never-logged-in user -> must NOT count in activeLast7d
    const beforeAnalytics = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    const beforeActive7d = beforeAnalytics.body.data.users.activeLast7d as number;

    await getPool().query(
      `INSERT INTO users (email, password_hash, full_name, role, is_active, last_login_at, last_activity_at)
       VALUES ($1, 'hash', 'Never Logged In', 'USER', TRUE, NULL, NULL)`,
      [`admin-test-${RUN_ID}-neverlogin@example.com`],
    );

    const afterNeverLogin = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(afterNeverLogin.body.data.users.activeLast7d).toBe(beforeActive7d);

    // 3. Handover resolved_at attribution & UTC half-open [start, end) boundary test
    const foundId = await createReport(app, regular, { title: "Boundary Handover Item" });
    const claimRes = await request(app)
      .post("/api/v1/claims")
      .set("Authorization", `Bearer ${mod.accessToken}`)
      .set("Cookie", mod.cookies)
      .set("x-csrf-token", mod.csrfToken)
      .send({
        reportId: foundId,
        description: "Boundary claim",
        identifyingDetails: "Boundary detail",
      });
    expect(claimRes.status).toBe(201);
    const claimId = claimRes.body.data.id as string;

    // Insert RESOLVED handover created on 2025-11-15T12:00:00Z, resolved on 2025-12-01T00:00:00Z (exact UTC start boundary)
    await getPool().query(
      `INSERT INTO item_handovers (claim_id, report_id, finder_user_id, claimant_user_id, status, created_at, resolved_at)
       VALUES ($1, $2, $3, $4, 'RESOLVED', '2025-11-15T12:00:00.000Z', '2025-12-01T00:00:00.000Z')`,
      [claimId, foundId, regular.userId, mod.userId],
    );

    // Querying 2025-11-01..2025-11-30 must return 0 resolved handovers (because resolved_at is in Dec, not Nov!)
    const novAnalytics = await request(app)
      .get("/api/v1/admin/analytics?from=2025-11-01&to=2025-11-30")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(novAnalytics.status).toBe(200);
    expect(novAnalytics.body.data.reunifications.resolvedHandoversCount).toBe(0);

    // Querying 2025-12-01..2025-12-01 includes exact 2025-12-01T00:00:00Z
    const dec1Analytics = await request(app)
      .get("/api/v1/admin/analytics?from=2025-12-01&to=2025-12-01")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(dec1Analytics.status).toBe(200);
    expect(dec1Analytics.body.data.reunifications.resolvedHandoversCount).toBe(1);

    // Querying 2025-11-30..2025-11-30 excludes exact 2025-12-01T00:00:00Z (exclusive end boundary)
    const nov30Analytics = await request(app)
      .get("/api/v1/admin/analytics?from=2025-11-30&to=2025-11-30")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(nov30Analytics.status).toBe(200);
    expect(nov30Analytics.body.data.reunifications.resolvedHandoversCount).toBe(0);

    // Reversed & invalid date ranges -> 400
    const reversed = await request(app)
      .get("/api/v1/admin/analytics?from=2025-12-10&to=2025-12-01")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(reversed.status).toBe(400);

    const invalidDate = await request(app)
      .get("/api/v1/admin/analytics?from=2025-02-30&to=2025-03-01")
      .set("Authorization", `Bearer ${mod.accessToken}`);
    expect(invalidDate.status).toBe(400);
  });

  it("handles temporary suspension expiry, permanent suspension, independent deactivation, and revoked session non-reuse", async () => {
    const admin = await createVerifiedUser(app, `admin-test-${RUN_ID}-exp-admin@example.com`, "Exp Admin", "ADMIN");
    const target = await createVerifiedUser(app, `admin-test-${RUN_ID}-exp-user@example.com`, "Exp User", "USER");

    const baseline = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${admin.accessToken}`);
    const baseSuspended = baseline.body.data.users.suspendedCount as number;

    // 1. Temporary suspension blocks login & API before expiry
    const susTemp = await request(app)
      .patch(`/api/v1/admin/users/${target.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .set("Cookie", admin.cookies)
      .set("x-csrf-token", admin.csrfToken)
      .send({
        action: "SUSPEND",
        reason: "Temp suspension test",
        suspendedUntil: new Date(Date.now() + 3600_000).toISOString(),
      });
    expect(susTemp.status).toBe(200);

    const blockedLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: `admin-test-${RUN_ID}-exp-user@example.com`, password: TEST_PASSWORD });
    expect(blockedLogin.status).toBe(403);
    expect(blockedLogin.body.error.code).toBe("ACCOUNT_SUSPENDED");

    const blockedApi = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${target.accessToken}`);
    expect(blockedApi.status).toBe(401);

    const duringSus = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${admin.accessToken}`);
    expect(duringSus.body.data.users.suspendedCount).toBe(baseSuspended + 1);

    // 2. Expire temporary suspension deterministically in DB
    await getPool().query(
      "UPDATE users SET suspended_until = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [target.userId],
    );

    // Old refresh cookie remains permanently revoked even after suspension expiry
    const oldRefresh = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", target.cookies)
      .set("x-csrf-token", target.csrfToken);
    expect(oldRefresh.status).toBe(401);

    // Fresh login succeeds automatically after expiry without manual reinstatement
    const freshLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: `admin-test-${RUN_ID}-exp-user@example.com`, password: TEST_PASSWORD });
    expect(freshLogin.status).toBe(200);

    const allowedApi = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${freshLogin.body.data.accessToken as string}`);
    expect(allowedApi.status).toBe(200);

    // Analytics no longer counts expired temporary suspension as suspended
    const afterExpiry = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${admin.accessToken}`);
    expect(afterExpiry.body.data.users.suspendedCount).toBe(baseSuspended);

    // 3. Permanent suspension remains effective until explicit ADMIN reinstatement
    const susPerm = await request(app)
      .patch(`/api/v1/admin/users/${target.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .set("Cookie", admin.cookies)
      .set("x-csrf-token", admin.csrfToken)
      .send({ action: "SUSPEND", reason: "Permanent suspension test", suspendedUntil: null });
    expect(susPerm.status).toBe(200);

    const permBlocked = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: `admin-test-${RUN_ID}-exp-user@example.com`, password: TEST_PASSWORD });
    expect(permBlocked.status).toBe(403);

    // 4. Independent deactivation (is_active = FALSE) remains blocked even after REINSTATE
    await getPool().query("UPDATE users SET is_active = FALSE WHERE id = $1", [target.userId]);
    const reinstateDeactivated = await request(app)
      .patch(`/api/v1/admin/users/${target.userId}/status`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .set("Cookie", admin.cookies)
      .set("x-csrf-token", admin.csrfToken)
      .send({ action: "REINSTATE", reason: "Clearing suspension only" });
    expect(reinstateDeactivated.status).toBe(200);
    expect(reinstateDeactivated.body.data.isSuspended).toBe(false);
    expect(reinstateDeactivated.body.data.isActive).toBe(false);

    const stillBlockedLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: `admin-test-${RUN_ID}-exp-user@example.com`, password: TEST_PASSWORD });
    expect(stillBlockedLogin.status).toBe(403);
    expect(stillBlockedLogin.body.error.code).toBe("ACCOUNT_INACTIVE");
  });

  it("records last_activity_at only on completed 2xx/3xx non-polling requests and respects throttling", async () => {
    const actor = await createVerifiedUser(app, `admin-test-${RUN_ID}-act@example.com`, "Activity User", "USER");

    // Reset last_activity_at to NULL
    await getPool().query("UPDATE users SET last_activity_at = NULL WHERE id = $1", [actor.userId]);

    // 1. Excluded polling endpoint (GET /api/v1/notifications/unread-count) does NOT record activity
    const pollRes = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set("Authorization", `Bearer ${actor.accessToken}`);
    expect(pollRes.status).toBe(200);
    await flushPendingActivityUpdates();
    const afterPoll = await getPool().query<{ last_activity_at: Date | null }>(
      "SELECT last_activity_at FROM users WHERE id = $1",
      [actor.userId],
    );
    expect(afterPoll.rows[0]!.last_activity_at).toBeNull();

    // 2. Authenticated 4xx request (404) does NOT record activity
    const notFoundRes = await request(app)
      .get("/api/v1/reports/00000000-0000-4000-8000-000000000000")
      .set("Authorization", `Bearer ${actor.accessToken}`);
    expect(notFoundRes.status).toBe(404);
    await flushPendingActivityUpdates();
    const after404 = await getPool().query<{ last_activity_at: Date | null }>(
      "SELECT last_activity_at FROM users WHERE id = $1",
      [actor.userId],
    );
    expect(after404.rows[0]!.last_activity_at).toBeNull();

    // 3. Successful eligible authenticated request (GET /api/v1/reports/mine -> 200) records activity
    const okRes = await request(app)
      .get("/api/v1/reports/mine")
      .set("Authorization", `Bearer ${actor.accessToken}`);
    expect(okRes.status).toBe(200);
    await flushPendingActivityUpdates();
    const afterOk = await getPool().query<{ last_activity_at: Date | null }>(
      "SELECT last_activity_at FROM users WHERE id = $1",
      [actor.userId],
    );
    expect(afterOk.rows[0]!.last_activity_at).not.toBeNull();
    const recordedTs = afterOk.rows[0]!.last_activity_at!.getTime();

    // 4. Throttling: immediate second 200 request within 5m does NOT overwrite timestamp
    const okRes2 = await request(app)
      .get("/api/v1/reports/mine")
      .set("Authorization", `Bearer ${actor.accessToken}`);
    expect(okRes2.status).toBe(200);
    await flushPendingActivityUpdates();
    const afterThrottle = await getPool().query<{ last_activity_at: Date | null }>(
      "SELECT last_activity_at FROM users WHERE id = $1",
      [actor.userId],
    );
    expect(afterThrottle.rows[0]!.last_activity_at!.getTime()).toBe(recordedTs);
  });
});
