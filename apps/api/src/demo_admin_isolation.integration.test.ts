import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { demoUuid, seedDemoData } from "./db/seed-demo.js";
import { hashPassword, signAccessToken } from "./utils/crypto.js";

let dbAvailable = true;
const DEMO_PASS = "DemoIsolationTest!2026";
const REAL_PASS = "RealUserTest!2026";

describe("Public Demo ADMIN & MODERATOR Isolation Security", () => {
  const app = createApp({ authRateLimitMax: 300 });
  const suffix = `${Date.now()}`;
  const realUserEmail = `real-user-${suffix}@example.com`;
  const realAdminEmail = `real-admin-${suffix}@example.com`;
  let realUserId = "";
  let realAdminId = "";
  let realReportId = "";
  let realClaimId = "";
  let realHandoverId = "";

  beforeAll(async () => {
    try {
      await getPool().query("SELECT 1");
      await runMigrations();
    } catch {
      dbAvailable = false;
      return;
    }

    await seedDemoData({ demoPassword: DEMO_PASS, skipMatching: true });

    const pool = getPool();
    const realHash = await hashPassword(REAL_PASS);

    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, email_verified_at, is_active)
       VALUES ($1, $2, 'Real Community User', 'USER', NOW(), TRUE)
       RETURNING id`,
      [realUserEmail, realHash],
    );
    realUserId = uRes.rows[0]!.id;

    const aRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, full_name, role, email_verified_at, is_active)
       VALUES ($1, $2, 'Real Production Admin', 'ADMIN', NOW(), TRUE)
       RETURNING id`,
      [realAdminEmail, realHash],
    );
    realAdminId = aRes.rows[0]!.id;

    const rRes = await pool.query<{ id: string }>(
      `INSERT INTO item_reports (
         user_id, report_type, title, description, category,
         location_description, incident_date, status, moderation_status
       )
       VALUES ($1, 'FOUND', 'Real User Private Found Item', 'Real report description', 'ELECTRONICS',
               'Real Location', CURRENT_DATE, 'OPEN', 'HIDDEN')
       RETURNING id`,
      [realUserId],
    );
    realReportId = rRes.rows[0]!.id;

    const cRes = await pool.query<{ id: string }>(
      `INSERT INTO claims (
         report_id, claimant_user_id, description, identifying_details, status
       )
       VALUES ($1, $2, 'Real claim', 'Real details', 'APPROVED')
       RETURNING id`,
      [realReportId, realUserId],
    );
    realClaimId = cRes.rows[0]!.id;

    const hRes = await pool.query<{ id: string }>(
      `INSERT INTO item_handovers (
         claim_id, report_id, finder_user_id, claimant_user_id, status, dispute_reason, disputed_by_user_id, disputed_at
       )
       VALUES ($1, $2, $3, $3, 'DISPUTED', 'Real dispute', $3, NOW())
       RETURNING id`,
      [realClaimId, realReportId, realUserId],
    );
    realHandoverId = hRes.rows[0]!.id;
  });

  afterAll(async () => {
    if (dbAvailable) {
      const pool = getPool();
      await pool.query("DELETE FROM item_reports WHERE id = $1", [realReportId]).catch(() => null);
      await pool
        .query("DELETE FROM item_reports WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@demo.lostloop.local')")
        .catch(() => null);
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[realUserId, realAdminId]]).catch(() => null);
    }
    await closePool();
    await closeRedis();
  });

  async function sessionForUser(userId: string, role: "USER" | "MODERATOR" | "ADMIN") {
    const { token } = signAccessToken(userId, role);
    const csrfToken = "isolated-csrf-token-12345";
    return {
      accessToken: token,
      cookies: `lostloop_csrf_token=${csrfToken}`,
      csrfToken,
    };
  }

  it("isolates demo ADMIN/MODERATOR from real users and production-wide actions while preserving demo & real ADMIN workflows", async () => {
    if (!dbAvailable) return;

    const demoUser = await sessionForUser(demoUuid("user:user_aarav"), "USER");
    const demoMod = await sessionForUser(demoUuid("user:mod_meera"), "MODERATOR");
    const demoAdmin = await sessionForUser(demoUuid("user:admin_vikram"), "ADMIN");

    const realAdminLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: realAdminEmail, password: REAL_PASS });
    expect(realAdminLogin.status).toBe(200);
    const realAdmin = { accessToken: realAdminLogin.body.data.accessToken as string };

    // 1. Demo ADMIN can view demo-scoped analytics (excludes real user & real hidden report)
    const demoAnalytics = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`);
    expect(demoAnalytics.status).toBe(200);
    expect(demoAnalytics.body.data.users.totalRegistered).toBe(7);

    // 2. Demo ADMIN cannot inspect real users via list or detail
    const demoUsersList = await request(app)
      .get("/api/v1/admin/users?limit=100")
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`);
    expect(demoUsersList.status).toBe(200);
    const listedEmails = (demoUsersList.body.data.items as Array<{ email: string }>).map((u) => u.email);
    expect(listedEmails).not.toContain(realUserEmail);
    expect(listedEmails).not.toContain(realAdminEmail);

    const demoRealUserDetail = await request(app)
      .get(`/api/v1/admin/users/${realUserId}`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`);
    expect(demoRealUserDetail.status).toBe(403);
    expect(demoRealUserDetail.body.error.code).toBe("DEMO_ISOLATION_FORBIDDEN");

    // 3. Demo ADMIN cannot suspend real user (even with spoofed headers/query params)
    const demoSuspendReal = await request(app)
      .patch(`/api/v1/admin/users/${realUserId}/status?demo=false`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken)
      .set("X-Demo-Bypass", "true")
      .send({ action: "SUSPEND", reason: "Attempted real user suspension" });
    expect(demoSuspendReal.status).toBe(403);
    expect(demoSuspendReal.body.error.code).toBe("DEMO_ISOLATION_FORBIDDEN");

    // 4. Demo ADMIN cannot inspect or moderate real user reports, claims, or handovers
    const demoRealReportDetail = await request(app)
      .get(`/api/v1/admin/reports/${realReportId}`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`);
    expect(demoRealReportDetail.status).toBe(403);

    const demoModerateRealReport = await request(app)
      .patch(`/api/v1/admin/reports/${realReportId}/moderation`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken)
      .send({ action: "APPROVE", reason: "Attempted real report moderation" });
    expect(demoModerateRealReport.status).toBe(403);

    const demoRealClaim = await request(app)
      .get(`/api/v1/claims/${realClaimId}`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`);
    expect(demoRealClaim.status).toBe(403);

    const demoRealHandover = await request(app)
      .get(`/api/v1/handovers/${realHandoverId}`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`);
    expect(demoRealHandover.status).toBe(403);

    const demoResolveRealDispute = await request(app)
      .patch(`/api/v1/handovers/${realHandoverId}/resolve`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken)
      .send({ outcome: "CANCELLED", resolutionNotes: "Attempted real dispute resolution" });
    expect(demoResolveRealDispute.status).toBe(403);

    // 5. Demo USER cannot escalate privileges via /users/me (strict schema rejects role: "ADMIN")
    const escalateRes = await request(app)
      .patch("/api/v1/users/me")
      .set("Authorization", `Bearer ${demoUser.accessToken}`)
      .send({ fullName: "Aarav Sharma (Demo User)", role: "ADMIN" });
    expect(escalateRes.status).toBe(400);
    const meAfter = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${demoUser.accessToken}`);
    expect(meAfter.status).toBe(200);
    expect(meAfter.body.data.role).toBe("USER");

    // 6. Demo ADMIN cannot trigger production-wide re-embedding or suspicious-activity scans
    const reembedRes = await request(app)
      .post("/api/v1/reports/reembed")
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken);
    expect(reembedRes.status).toBe(403);
    expect(reembedRes.body.error.code).toBe("DEMO_ISOLATION_FORBIDDEN");

    const scanRes = await request(app)
      .post("/api/v1/admin/suspicious-activity/scan")
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken);
    expect(scanRes.status).toBe(403);
    expect(scanRes.body.error.code).toBe("DEMO_ISOLATION_FORBIDDEN");

    // 7. Demo ADMIN CAN perform permitted demo moderation (suspend/reinstate secondary demo user)
    const secondaryDemoId = demoUuid("user:user_rohan");
    const suspendSecondary = await request(app)
      .patch(`/api/v1/admin/users/${secondaryDemoId}/status`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken)
      .send({ action: "SUSPEND", reason: "Demo moderation workflow check" });
    expect(suspendSecondary.status).toBe(200);
    expect(suspendSecondary.body.data.isCurrentlySuspended).toBe(true);

    const reinstateSecondary = await request(app)
      .patch(`/api/v1/admin/users/${secondaryDemoId}/status`)
      .set("Authorization", `Bearer ${demoAdmin.accessToken}`)
      .set("Cookie", demoAdmin.cookies)
      .set("X-CSRF-Token", demoAdmin.csrfToken)
      .send({ action: "REINSTATE", reason: "Restoring secondary demo user" });
    expect(reinstateSecondary.status).toBe(200);
    expect(reinstateSecondary.body.data.isCurrentlySuspended).toBe(false);

    // 8. USER & MODERATOR RBAC remain unchanged
    const userAdmin = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${demoUser.accessToken}`);
    expect(userAdmin.status).toBe(403);

    const modAnalytics = await request(app)
      .get("/api/v1/admin/analytics")
      .set("Authorization", `Bearer ${demoMod.accessToken}`);
    expect(modAnalytics.status).toBe(200);

    const modSuspend = await request(app)
      .patch(`/api/v1/admin/users/${secondaryDemoId}/status`)
      .set("Authorization", `Bearer ${demoMod.accessToken}`)
      .set("Cookie", demoMod.cookies)
      .set("X-CSRF-Token", demoMod.csrfToken)
      .send({ action: "SUSPEND", reason: "Moderator cannot suspend" });
    expect(modSuspend.status).toBe(403);

    // 10. Ordinary non-demo ADMIN retains full access to real users & real reports
    const realAdminUserDetail = await request(app)
      .get(`/api/v1/admin/users/${realUserId}`)
      .set("Authorization", `Bearer ${realAdmin.accessToken}`);
    expect(realAdminUserDetail.status).toBe(200);
    expect(realAdminUserDetail.body.data.user.email).toBe(realUserEmail);
  }, 30_000);
});
