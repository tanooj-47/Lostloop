import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";
import { hashToken } from "./utils/crypto.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";
const NEW_PASSWORD = "NewPassword456!";

function extractTokenFromEmail(text: string): string {
  const match = text.match(/token=([^\s&]+)/);
  if (!match?.[1]) {
    throw new Error("Token not found in email body");
  }
  return decodeURIComponent(match[1]);
}

function getCookieValue(setCookies: string[] | string | undefined, name: string): string | null {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  for (const cookie of list) {
    const [pair] = cookie.split(";");
    if (!pair) continue;
    const eqIndex = pair.indexOf("=");
    if (eqIndex === -1) continue;
    const key = pair.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(pair.slice(eqIndex + 1));
    }
  }
  return null;
}

describe("Phase 2 Auth & User Management Integration (PostgreSQL)", () => {
  const app = createApp({ authRateLimitMax: 100 });

  beforeAll(async () => {
    setEmailProvider(emailProvider);
    await runMigrations();
  });

  beforeEach(async () => {
    emailProvider.clear();
    const pool = getPool();
    await pool.query("DELETE FROM users WHERE email LIKE '%@lostloop-test.local'");
  });

  afterAll(async () => {
    const pool = getPool();
    await pool.query("DELETE FROM users WHERE email LIKE '%@lostloop-test.local'");
    await Promise.all([closePool(), closeRedis()]);
  });

  it("handles registration, validation, password hashing, and duplicate rejection", async () => {
    const email = "alice@lostloop-test.local";

    const invalidEmailRes = await request(app).post("/api/v1/auth/register").send({
      email: "not-an-email",
      password: TEST_PASSWORD,
      fullName: "Alice",
    });
    expect(invalidEmailRes.status).toBe(400);

    const weakPwdRes = await request(app).post("/api/v1/auth/register").send({
      email,
      password: "weak",
      fullName: "Alice",
    });
    expect(weakPwdRes.status).toBe(400);

    const escalationRes = await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "Alice",
      role: "ADMIN",
    });
    expect(escalationRes.status).toBe(400);

    const registerRes = await request(app).post("/api/v1/auth/register").send({
      email: "  Alice@LostLoop-Test.Local ",
      password: TEST_PASSWORD,
      fullName: "Alice Tester",
    });
    expect(registerRes.status).toBe(201);
    expect(registerRes.body.data.user.email).toBe(email);
    expect(registerRes.body.data.user.role).toBe("USER");
    expect(registerRes.body.data.user.emailVerified).toBe(false);
    expect(registerRes.body.data.user.passwordHash).toBeUndefined();
    expect(emailProvider.sent).toHaveLength(1);

    const dbRow = await getPool().query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE email = $1",
      [email],
    );
    expect(dbRow.rows[0]?.password_hash.startsWith("$argon2id$")).toBe(true);
    expect(dbRow.rows[0]?.password_hash).not.toBe(TEST_PASSWORD);

    const dupRes = await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "Alice Duplicate",
    });
    expect(dupRes.status).toBe(409);
  });

  it("enforces email verification, expiration, and single-use tokens", async () => {
    const email = "verify@lostloop-test.local";
    await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "Verify User",
    });

    const unverifiedLogin = await request(app).post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    expect(unverifiedLogin.status).toBe(403);
    expect(unverifiedLogin.body.error.code).toBe("EMAIL_NOT_VERIFIED");

    const token = extractTokenFromEmail(emailProvider.sent[0]!.text);

    const verifyRes = await request(app).post("/api/v1/auth/verify-email").send({ token });
    expect(verifyRes.status).toBe(200);

    const reuseRes = await request(app).post("/api/v1/auth/verify-email").send({ token });
    expect(reuseRes.status).toBe(400);
    expect(reuseRes.body.error.code).toBe("VERIFICATION_TOKEN_USED");

    const expiredEmail = "expired@lostloop-test.local";
    await request(app).post("/api/v1/auth/register").send({
      email: expiredEmail,
      password: TEST_PASSWORD,
      fullName: "Expired User",
    });
    const expiredToken = extractTokenFromEmail(emailProvider.sent[1]!.text);
    await getPool().query(
      "UPDATE email_verification_tokens SET expires_at = NOW() - INTERVAL '1 hour' WHERE hashed_token = $1",
      [hashToken(expiredToken)],
    );
    const expiredRes = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ token: expiredToken });
    expect(expiredRes.status).toBe(400);
    expect(expiredRes.body.error.code).toBe("VERIFICATION_TOKEN_EXPIRED");
  });

  it("supports login, refresh rotation, reuse detection, CSRF, logout, and logout-all", async () => {
    const email = "session@lostloop-test.local";
    await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "Session User",
    });
    const verifyToken = extractTokenFromEmail(emailProvider.sent[0]!.text);
    await request(app).post("/api/v1/auth/verify-email").send({ token: verifyToken });

    const wrongPwd = await request(app).post("/api/v1/auth/login").send({
      email,
      password: "WrongPassword1!",
    });
    expect(wrongPwd.status).toBe(401);

    const agent = request.agent(app);
    const loginRes = await agent.post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    expect(loginRes.status).toBe(200);
    const accessToken1 = loginRes.body.data.accessToken as string;
    const csrf1 = getCookieValue(loginRes.headers["set-cookie"], "lostloop_csrf_token")!;
    const refresh1 = getCookieValue(loginRes.headers["set-cookie"], "lostloop_refresh_token")!;
    expect(csrf1).toBeTruthy();
    expect(refresh1).toBeTruthy();

    // CSRF protection check
    const noCsrfRes = await agent.post("/api/v1/auth/refresh");
    expect(noCsrfRes.status).toBe(403);
    expect(noCsrfRes.body.error.code).toBe("CSRF_INVALID");

    // Valid refresh rotates token
    const refreshRes = await agent.post("/api/v1/auth/refresh").set("X-CSRF-Token", csrf1);
    expect(refreshRes.status).toBe(200);
    const csrf2 = getCookieValue(refreshRes.headers["set-cookie"], "lostloop_csrf_token")!;
    const refresh2 = getCookieValue(refreshRes.headers["set-cookie"], "lostloop_refresh_token")!;
    expect(refresh2).not.toBe(refresh1);

    // Invalid refresh token rejected
    const invalidRefreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [`lostloop_refresh_token=invalid_token_value`, `lostloop_csrf_token=${csrf2}`])
      .set("X-CSRF-Token", csrf2);
    expect(invalidRefreshRes.status).toBe(401);

    // Reuse detection: replaying refresh1 revokes the entire token family (including refresh2!)
    const replayRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [`lostloop_refresh_token=${refresh1}`, `lostloop_csrf_token=${csrf2}`])
      .set("X-CSRF-Token", csrf2);
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error.code).toBe("REFRESH_TOKEN_REUSE");

    const afterReplayRes = await agent.post("/api/v1/auth/refresh").set("X-CSRF-Token", csrf2);
    expect(afterReplayRes.status).toBe(401);

    // Login again and test logout + logout-all
    const login2 = await agent.post("/api/v1/auth/login").send({ email, password: TEST_PASSWORD });
    const csrf3 = getCookieValue(login2.headers["set-cookie"], "lostloop_csrf_token")!;
    const logoutRes = await agent.post("/api/v1/auth/logout").set("X-CSRF-Token", csrf3);
    expect(logoutRes.status).toBe(200);

    const afterLogoutRefresh = await agent.post("/api/v1/auth/refresh").set("X-CSRF-Token", csrf3);
    expect(afterLogoutRefresh.status).toBe(401);

    // Login and test logout-all
    const login3 = await agent.post("/api/v1/auth/login").send({ email, password: TEST_PASSWORD });
    const access3 = login3.body.data.accessToken as string;
    const csrf4 = getCookieValue(login3.headers["set-cookie"], "lostloop_csrf_token")!;
    const logoutAllRes = await agent
      .post("/api/v1/auth/logout-all")
      .set("Authorization", `Bearer ${access3}`)
      .set("X-CSRF-Token", csrf4);
    expect(logoutAllRes.status).toBe(200);
    expect(accessToken1).toBeTruthy();
  });

  it("handles password recovery, single-use reset, and session revocation", async () => {
    const email = "reset@lostloop-test.local";
    await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "Reset User",
    });
    const verifyToken = extractTokenFromEmail(emailProvider.sent[0]!.text);
    await request(app).post("/api/v1/auth/verify-email").send({ token: verifyToken });

    const agent = request.agent(app);
    const loginRes = await agent.post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    const csrf = getCookieValue(loginRes.headers["set-cookie"], "lostloop_csrf_token")!;

    const forgotRes = await request(app).post("/api/v1/auth/forgot-password").send({ email });
    expect(forgotRes.status).toBe(200);
    expect(emailProvider.sent).toHaveLength(2);

    // Non-existent email returns same generic 200 without enumeration
    const unknownForgot = await request(app)
      .post("/api/v1/auth/forgot-password")
      .send({ email: "nobody@lostloop-test.local" });
    expect(unknownForgot.status).toBe(200);
    expect(emailProvider.sent).toHaveLength(2);

    const invalidReset = await request(app).post("/api/v1/auth/reset-password").send({
      token: "nonexistent_reset_token",
      newPassword: NEW_PASSWORD,
    });
    expect(invalidReset.status).toBe(400);

    const resetToken = extractTokenFromEmail(emailProvider.sent[1]!.text);
    const resetRes = await request(app).post("/api/v1/auth/reset-password").send({
      token: resetToken,
      newPassword: NEW_PASSWORD,
    });
    expect(resetRes.status).toBe(200);

    // Reuse of reset token rejected
    const reuseReset = await request(app).post("/api/v1/auth/reset-password").send({
      token: resetToken,
      newPassword: NEW_PASSWORD,
    });
    expect(reuseReset.status).toBe(400);
    expect(reuseReset.body.error.code).toBe("RESET_TOKEN_USED");

    // Existing refresh session was revoked
    const refreshAfterReset = await agent.post("/api/v1/auth/refresh").set("X-CSRF-Token", csrf);
    expect(refreshAfterReset.status).toBe(401);

    // Login with new password succeeds
    const newLogin = await request(app).post("/api/v1/auth/login").send({
      email,
      password: NEW_PASSWORD,
    });
    expect(newLogin.status).toBe(200);
  });

  it("supports profile retrieval/update, blocks role escalation, and enforces RBAC", async () => {
    const email = "rbac@lostloop-test.local";
    await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "RBAC User",
    });
    const verifyToken = extractTokenFromEmail(emailProvider.sent[0]!.text);
    await request(app).post("/api/v1/auth/verify-email").send({ token: verifyToken });

    const loginRes = await request(app).post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    const token = loginRes.body.data.accessToken as string;

    const meRes = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.email).toBe(email);
    expect(meRes.body.data.role).toBe("USER");

    const updateRes = await request(app)
      .patch("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ fullName: "Updated RBAC User", avatarUrl: "https://example.com/avatar.png" });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.fullName).toBe("Updated RBAC User");

    // Attempted role escalation rejected
    const escalateRes = await request(app)
      .patch("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "ADMIN" });
    expect(escalateRes.status).toBe(400);

    // USER blocked from MODERATOR and ADMIN routes
    const modFail = await request(app)
      .get("/api/v1/users/roles/moderator")
      .set("Authorization", `Bearer ${token}`);
    expect(modFail.status).toBe(403);

    const adminFail = await request(app)
      .get("/api/v1/users/roles/admin")
      .set("Authorization", `Bearer ${token}`);
    expect(adminFail.status).toBe(403);

    // Promote to MODERATOR in DB and verify
    await getPool().query("UPDATE users SET role = 'MODERATOR' WHERE email = $1", [email]);
    const modLogin = await request(app).post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    const modToken = modLogin.body.data.accessToken as string;
    const modOk = await request(app)
      .get("/api/v1/users/roles/moderator")
      .set("Authorization", `Bearer ${modToken}`);
    expect(modOk.status).toBe(200);
    const adminStillFail = await request(app)
      .get("/api/v1/users/roles/admin")
      .set("Authorization", `Bearer ${modToken}`);
    expect(adminStillFail.status).toBe(403);

    // Promote to ADMIN in DB and verify
    await getPool().query("UPDATE users SET role = 'ADMIN' WHERE email = $1", [email]);
    const adminLogin = await request(app).post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    const adminToken = adminLogin.body.data.accessToken as string;
    const adminOk = await request(app)
      .get("/api/v1/users/roles/admin")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminOk.status).toBe(200);
  });

  it("enforces rate limiting on auth endpoints", async () => {
    const limitedApp = createApp({ authRateLimitMax: 2 });

    const r1 = await request(limitedApp).post("/api/v1/auth/forgot-password").send({
      email: "rate1@lostloop-test.local",
    });
    const r2 = await request(limitedApp).post("/api/v1/auth/forgot-password").send({
      email: "rate2@lostloop-test.local",
    });
    const r3 = await request(limitedApp).post("/api/v1/auth/forgot-password").send({
      email: "rate3@lostloop-test.local",
    });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error.code).toBe("RATE_LIMITED");
  });

  it("rejects unsigned alg=none JWTs and handles concurrent refresh safely", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({ sub: "00000000-0000-0000-0000-000000000000", role: "ADMIN", type: "access" }),
    ).toString("base64url");
    const forgedToken = `${header}.${payload}.`;

    const forgedRes = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${forgedToken}`);
    expect(forgedRes.status).toBe(401);

    const email = "concurrent@lostloop-test.local";
    await request(app).post("/api/v1/auth/register").send({
      email,
      password: TEST_PASSWORD,
      fullName: "Concurrent User",
    });
    const verifyToken = extractTokenFromEmail(emailProvider.sent[0]!.text);
    await request(app).post("/api/v1/auth/verify-email").send({ token: verifyToken });

    const loginRes = await request(app).post("/api/v1/auth/login").send({
      email,
      password: TEST_PASSWORD,
    });
    const csrf = getCookieValue(loginRes.headers["set-cookie"], "lostloop_csrf_token")!;
    const refresh = getCookieValue(loginRes.headers["set-cookie"], "lostloop_refresh_token")!;

    const [resA, resB] = await Promise.all([
      request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", [`lostloop_refresh_token=${refresh}`, `lostloop_csrf_token=${csrf}`])
        .set("X-CSRF-Token", csrf),
      request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", [`lostloop_refresh_token=${refresh}`, `lostloop_csrf_token=${csrf}`])
        .set("X-CSRF-Token", csrf),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);
  });
});
