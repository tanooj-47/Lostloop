import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { updateUserRestriction } from "./services/admin/moderation.service.js";
import {
  loginUser,
  logoutAllSessions,
  logoutSession,
  refreshSession,
  registerUser,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
} from "./services/auth.service.js";
import { setEmailProvider } from "./services/email/index.js";
import { InMemoryEmailProvider } from "./services/email/memory-email-provider.js";
import { hashToken } from "./utils/crypto.js";

process.env.NODE_ENV = "test";
getEnv();

const emailProvider = new InMemoryEmailProvider();
const TEST_PASSWORD = "Password123!";
const RUN_ID = Date.now().toString(36);

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Waits until PostgreSQL reports a backend specifically blocked by `holderPid`
 * via `pg_blocking_pids(pid)`, proving deterministic row-lock contention.
 */
async function waitForBlockedByPid(holderPid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await getPool().query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND state = 'active'
         AND $1::int = ANY(pg_blocking_pids(pid))`,
      [holderPid],
    );
    if (Number(res.rows[0]?.cnt ?? 0) > 0) {
      return;
    }
    await new Promise((r) => setImmediate(r));
  }
  throw new Error(`Timed out waiting for PostgreSQL backend blocked by PID ${holderPid}`);
}

async function createVerifiedAccount(
  email: string,
  fullName: string,
  role: "USER" | "ADMIN" = "USER",
) {
  await registerUser({ email, password: TEST_PASSWORD, fullName });
  const emailMsg = emailProvider.sent
    .filter((m) => m.to.toLowerCase() === email.toLowerCase())
    .pop();
  const tokenMatch = emailMsg?.text.match(/token=([^\s&]+)/);
  await verifyEmail(decodeURIComponent(tokenMatch![1]!));
  const userRes = await getPool().query<{ id: string }>("SELECT id FROM users WHERE email = $1", [
    email.toLowerCase(),
  ]);
  const userId = userRes.rows[0]!.id;
  if (role === "ADMIN") {
    await getPool().query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [userId]);
  }
  return userId;
}

describe("Phase 9 Logout & Session Revocation PostgreSQL Concurrency Guarantees", () => {
  beforeAll(async () => {
    setEmailProvider(emailProvider);
    await runMigrations();
  });

  beforeEach(() => {
    emailProvider.clear();
  });

  afterAll(async () => {
    await getPool().query(
      "DELETE FROM users WHERE email LIKE 'logout-conc-%@example.com' AND id NOT IN (SELECT actor_user_id FROM admin_audit_logs)",
    );
    await closePool();
    await closeRedis();
  });

  it("Test A: Single-session logout wins against refresh — refresh fails and 0 active sessions remain in family", async () => {
    const email = `logout-conc-${RUN_ID}-a@example.com`;
    const userId = await createVerifiedAccount(email, "Logout A");
    const loginRes = await loginUser({ email, password: TEST_PASSWORD });

    const locked = createDeferred<number>();
    const release = createDeferred();

    try {
      const logoutPromise = logoutSession(loginRes.refreshToken, {
        _syncHooks: {
          onUserLockAcquired: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            locked.resolve(pidRes.rows[0]!.pid);
            await release.promise;
          },
        },
      });

      const holderPid = await locked.promise;
      const refreshOutcomePromise = refreshSession({ rawRefreshToken: loginRes.refreshToken }).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      await waitForBlockedByPid(holderPid);

      release.resolve();
      await logoutPromise;

      const refreshOutcome = await refreshOutcomePromise;
      expect(refreshOutcome.ok).toBe(false);
      if (!refreshOutcome.ok) {
        expect((refreshOutcome.error as { statusCode?: number }).statusCode).toBe(401);
      }

      const active = await getPool().query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
        [userId],
      );
      expect(Number(active.rows[0]!.cnt)).toBe(0);
    } finally {
      release.resolve();
    }
  });

  it("Test B: Refresh wins against single-session logout — stale token logout revokes replacement in same family", async () => {
    const email = `logout-conc-${RUN_ID}-b@example.com`;
    const userId = await createVerifiedAccount(email, "Logout B");
    const loginRes = await loginUser({ email, password: TEST_PASSWORD });

    const beforeCommit = createDeferred<number>();
    const release = createDeferred();

    try {
      const refreshPromise = refreshSession({
        rawRefreshToken: loginRes.refreshToken,
        _syncHooks: {
          onBeforeCommit: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            beforeCommit.resolve(pidRes.rows[0]!.pid);
            await release.promise;
          },
        },
      });

      const holderPid = await beforeCommit.promise;
      const logoutPromise = logoutSession(loginRes.refreshToken);
      await waitForBlockedByPid(holderPid);

      release.resolve();
      const refreshRes = await refreshPromise;
      await logoutPromise;

      const sessions = await getPool().query<{ hashed_token: string; revoked_at: Date | null }>(
        "SELECT hashed_token, revoked_at FROM refresh_sessions WHERE user_id = $1",
        [userId],
      );
      expect(sessions.rows).toHaveLength(2);
      expect(sessions.rows.every((s) => s.revoked_at !== null)).toBe(true);

      await expect(refreshSession({ rawRefreshToken: loginRes.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
      });
      await expect(refreshSession({ rawRefreshToken: refreshRes.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
      });
    } finally {
      release.resolve();
    }
  });

  it("Test C: Logout-all wins against refresh across multiple session families", async () => {
    const email = `logout-conc-${RUN_ID}-c@example.com`;
    const userId = await createVerifiedAccount(email, "Logout C");
    const s1 = await loginUser({ email, password: TEST_PASSWORD });
    const s2 = await loginUser({ email, password: TEST_PASSWORD });

    const locked = createDeferred<number>();
    const release = createDeferred();

    try {
      const logoutAllPromise = logoutAllSessions(userId, {
        _syncHooks: {
          onUserLockAcquired: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            locked.resolve(pidRes.rows[0]!.pid);
            await release.promise;
          },
        },
      });

      const holderPid = await locked.promise;
      const refreshOutcomePromise = refreshSession({ rawRefreshToken: s1.refreshToken }).then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error }),
      );
      await waitForBlockedByPid(holderPid);

      release.resolve();
      await logoutAllPromise;

      const refreshOutcome = await refreshOutcomePromise;
      expect(refreshOutcome.ok).toBe(false);
      if (!refreshOutcome.ok) {
        expect((refreshOutcome.error as { statusCode?: number }).statusCode).toBe(401);
      }

      const active = await getPool().query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
        [userId],
      );
      expect(Number(active.rows[0]!.cnt)).toBe(0);

      await expect(refreshSession({ rawRefreshToken: s2.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
      });
    } finally {
      release.resolve();
    }
  });

  it("Test D: Refresh wins against logout-all — both old and replacement sessions are revoked", async () => {
    const email = `logout-conc-${RUN_ID}-d@example.com`;
    const userId = await createVerifiedAccount(email, "Logout D");
    const loginRes = await loginUser({ email, password: TEST_PASSWORD });

    const beforeCommit = createDeferred<number>();
    const release = createDeferred();

    try {
      const refreshPromise = refreshSession({
        rawRefreshToken: loginRes.refreshToken,
        _syncHooks: {
          onBeforeCommit: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            beforeCommit.resolve(pidRes.rows[0]!.pid);
            await release.promise;
          },
        },
      });

      const holderPid = await beforeCommit.promise;
      const logoutAllPromise = logoutAllSessions(userId);
      await waitForBlockedByPid(holderPid);

      release.resolve();
      const refreshRes = await refreshPromise;
      await logoutAllPromise;

      const sessions = await getPool().query<{ revoked_at: Date | null }>(
        "SELECT revoked_at FROM refresh_sessions WHERE user_id = $1",
        [userId],
      );
      expect(sessions.rows).toHaveLength(2);
      expect(sessions.rows.every((s) => s.revoked_at !== null)).toBe(true);

      await expect(refreshSession({ rawRefreshToken: refreshRes.refreshToken })).rejects.toMatchObject({
        statusCode: 401,
      });
    } finally {
      release.resolve();
    }
  });

  it("Test E: Logout-all versus concurrent login — both serial orderings preserve exact session invariants", async () => {
    const email = `logout-conc-${RUN_ID}-e@example.com`;
    const userId = await createVerifiedAccount(email, "Logout E");
    await loginUser({ email, password: TEST_PASSWORD });

    // Ordering 1: Logout-all acquires lock first -> login waits -> creates 1 fresh session after commit
    const locked1 = createDeferred<number>();
    const release1 = createDeferred();
    try {
      const logoutAllFirst = logoutAllSessions(userId, {
        _syncHooks: {
          onUserLockAcquired: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            locked1.resolve(pidRes.rows[0]!.pid);
            await release1.promise;
          },
        },
      });
      const holderPid1 = await locked1.promise;
      const loginAfterPromise = loginUser({ email, password: TEST_PASSWORD });
      await waitForBlockedByPid(holderPid1);

      release1.resolve();
      await logoutAllFirst;
      const loginAfter = await loginAfterPromise;

      const activeAfter1 = await getPool().query<{ hashed_token: string }>(
        "SELECT hashed_token FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
        [userId],
      );
      expect(activeAfter1.rows).toHaveLength(1);
      expect(activeAfter1.rows[0]!.hashed_token).toBe(hashToken(loginAfter.refreshToken));
    } finally {
      release1.resolve();
    }

    // Ordering 2: Login acquires lock first -> logout-all waits -> revokes the newly created login session
    const beforeCommit2 = createDeferred<number>();
    const release2 = createDeferred();
    try {
      const loginFirst = loginUser({
        email,
        password: TEST_PASSWORD,
        _syncHooks: {
          onBeforeCommit: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            beforeCommit2.resolve(pidRes.rows[0]!.pid);
            await release2.promise;
          },
        },
      });
      const holderPid2 = await beforeCommit2.promise;
      const logoutAllSecond = logoutAllSessions(userId);
      await waitForBlockedByPid(holderPid2);

      release2.resolve();
      const loginFirstRes = await loginFirst;
      await logoutAllSecond;

      const row = await getPool().query<{ revoked_at: Date | null }>(
        "SELECT revoked_at FROM refresh_sessions WHERE hashed_token = $1",
        [hashToken(loginFirstRes.refreshToken)],
      );
      expect(row.rows[0]?.revoked_at).not.toBeNull();

      const activeAfter2 = await getPool().query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
        [userId],
      );
      expect(Number(activeAfter2.rows[0]!.cnt)).toBe(0);
    } finally {
      release2.resolve();
    }
  });

  it("Test F: Single-session logout isolation — revokes target family descendants while unrelated family stays active", async () => {
    const email = `logout-conc-${RUN_ID}-f@example.com`;
    const userId = await createVerifiedAccount(email, "Logout F");

    const device1Login = await loginUser({ email, password: TEST_PASSWORD });
    const device1Rotated = await refreshSession({ rawRefreshToken: device1Login.refreshToken });
    const device2Login = await loginUser({ email, password: TEST_PASSWORD });

    // Logout using original (already-rotated) token from device 1 -> revokes device 1's active descendant too
    await logoutSession(device1Login.refreshToken);

    await expect(refreshSession({ rawRefreshToken: device1Rotated.refreshToken })).rejects.toMatchObject({
      statusCode: 401,
    });

    // Device 2's independent session family remains active and can still refresh
    const device2Rotated = await refreshSession({ rawRefreshToken: device2Login.refreshToken });
    expect(device2Rotated.accessToken).toBeTruthy();

    const active = await getPool().query<{ hashed_token: string }>(
      "SELECT hashed_token FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
      [userId],
    );
    expect(active.rows).toHaveLength(1);
    expect(active.rows[0]!.hashed_token).toBe(hashToken(device2Rotated.refreshToken));
  });

  it("Test G: Idempotency and invalid/unknown inputs behave safely without leaking token validity", async () => {
    const email = `logout-conc-${RUN_ID}-g@example.com`;
    const userId = await createVerifiedAccount(email, "Logout G");
    const loginRes = await loginUser({ email, password: TEST_PASSWORD });
    const rotated = await refreshSession({ rawRefreshToken: loginRes.refreshToken });

    // Repeated logout with rotated token, active token, revoked token, unknown token, undefined
    await expect(logoutSession(loginRes.refreshToken)).resolves.toBeUndefined();
    await expect(logoutSession(rotated.refreshToken)).resolves.toBeUndefined();
    await expect(logoutSession(rotated.refreshToken)).resolves.toBeUndefined();
    await expect(logoutSession("completely-unknown-token-value")).resolves.toBeUndefined();
    await expect(logoutSession(undefined)).resolves.toBeUndefined();

    // Logout-all when 0 active sessions exist and for nonexistent user UUID
    await expect(logoutAllSessions(userId)).resolves.toBeUndefined();
    await expect(logoutAllSessions("00000000-0000-4000-8000-000000000000")).resolves.toBeUndefined();
  });

  it("Test H0: Suspension does not resurrect revoked logout tokens after expiry", async () => {
    const adminId = await createVerifiedAccount(`logout-conc-${RUN_ID}-h0-admin@example.com`, "Logout H0 Admin", "ADMIN");
    const email = `logout-conc-${RUN_ID}-h0-user@example.com`;
    const userId = await createVerifiedAccount(email, "Logout H0 User");

    const s1 = await loginUser({ email, password: TEST_PASSWORD });
    await logoutSession(s1.refreshToken);

    await updateUserRestriction(
      userId,
      { userId: adminId, role: "ADMIN" },
      {
        action: "SUSPEND",
        reason: "Test H0 temp suspension",
        suspendedUntil: new Date(Date.now() + 3600_000).toISOString(),
      },
    );
    await getPool().query(
      "UPDATE users SET suspended_until = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [userId],
    );
    await expect(refreshSession({ rawRefreshToken: s1.refreshToken })).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it("Test H1: Logout acquires user lock first — resetPassword locks token, blocks on logout PID, then both succeed", async () => {
    const email = `logout-conc-${RUN_ID}-h1@example.com`;
    const userId = await createVerifiedAccount(email, "Logout H1 User");

    const s1 = await loginUser({ email, password: TEST_PASSWORD });
    const s2 = await loginUser({ email, password: TEST_PASSWORD });

    await requestPasswordReset(email);
    const resetEmail = emailProvider.sent
      .filter((m) => m.to.toLowerCase() === email.toLowerCase() && m.subject.toLowerCase().includes("reset"))
      .pop();
    const resetToken = decodeURIComponent(resetEmail!.text.match(/token=([^\s&]+)/)![1]!);

    const logoutLocked = createDeferred<number>();
    const releaseLogout = createDeferred();
    const resetTokenLocked = createDeferred();

    try {
      const logoutPromise = logoutSession(s1.refreshToken, {
        _syncHooks: {
          onUserLockAcquired: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            logoutLocked.resolve(pidRes.rows[0]!.pid);
            await releaseLogout.promise;
          },
        },
      });

      const logoutPid = await logoutLocked.promise;

      const resetPromise = resetPassword({
        rawToken: resetToken,
        newPassword: "NewPasswordH1!",
        _syncHooks: {
          onTokenLockAcquired: async () => {
            resetTokenLocked.resolve();
          },
        },
      });

      await resetTokenLocked.promise;
      await waitForBlockedByPid(logoutPid);

      releaseLogout.resolve();
      await Promise.all([logoutPromise, resetPromise]);

      const active = await getPool().query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
        [userId],
      );
      expect(Number(active.rows[0]!.cnt)).toBe(0);

      const tokenRow = await getPool().query<{ consumed_at: Date | null }>(
        "SELECT consumed_at FROM password_reset_tokens WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
        [userId],
      );
      expect(tokenRow.rows[0]?.consumed_at).not.toBeNull();

      await expect(refreshSession({ rawRefreshToken: s1.refreshToken })).rejects.toMatchObject({ statusCode: 401 });
      await expect(refreshSession({ rawRefreshToken: s2.refreshToken })).rejects.toMatchObject({ statusCode: 401 });
      await expect(loginUser({ email, password: "NewPasswordH1!" })).resolves.toBeTruthy();
    } finally {
      releaseLogout.resolve();
    }
  });

  it("Test H2: Password reset acquires user lock first — logout blocks on reset PID, then both succeed", async () => {
    const email = `logout-conc-${RUN_ID}-h2@example.com`;
    const userId = await createVerifiedAccount(email, "Logout H2 User");

    const s1 = await loginUser({ email, password: TEST_PASSWORD });
    const s2 = await loginUser({ email, password: TEST_PASSWORD });

    await requestPasswordReset(email);
    const resetEmail = emailProvider.sent
      .filter((m) => m.to.toLowerCase() === email.toLowerCase() && m.subject.toLowerCase().includes("reset"))
      .pop();
    const resetToken = decodeURIComponent(resetEmail!.text.match(/token=([^\s&]+)/)![1]!);

    const resetLocked = createDeferred<number>();
    const releaseReset = createDeferred();

    try {
      const resetPromise = resetPassword({
        rawToken: resetToken,
        newPassword: "NewPasswordH2!",
        _syncHooks: {
          onUserLockAcquired: async (client) => {
            const pidRes = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
            resetLocked.resolve(pidRes.rows[0]!.pid);
            await releaseReset.promise;
          },
        },
      });

      const resetPid = await resetLocked.promise;

      const logoutPromise = logoutSession(s1.refreshToken);
      await waitForBlockedByPid(resetPid);

      releaseReset.resolve();
      await Promise.all([resetPromise, logoutPromise]);

      const active = await getPool().query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
        [userId],
      );
      expect(Number(active.rows[0]!.cnt)).toBe(0);

      await expect(refreshSession({ rawRefreshToken: s1.refreshToken })).rejects.toMatchObject({ statusCode: 401 });
      await expect(refreshSession({ rawRefreshToken: s2.refreshToken })).rejects.toMatchObject({ statusCode: 401 });

      await expect(loginUser({ email, password: TEST_PASSWORD })).rejects.toMatchObject({
        code: "INVALID_CREDENTIALS",
      });
      const freshLogin = await loginUser({ email, password: "NewPasswordH2!" });
      expect(freshLogin.accessToken).toBeTruthy();
    } finally {
      releaseReset.resolve();
    }
  });
});
