import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getEnv } from "./config/env.js";
import { closeRedis } from "./config/redis.js";
import { runMigrations } from "./db/migrate.js";
import { closePool, getPool } from "./db/pool.js";
import { updateUserRestriction } from "./services/admin/moderation.service.js";
import { loginUser, refreshSession, registerUser, verifyEmail } from "./services/auth.service.js";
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
 * Polls pg_stat_activity until a backend is waiting on a relation/tuple/transactionid lock,
 * proving deterministic PostgreSQL lock contention without arbitrary sleeps.
 */
async function waitForLockContention(timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await getPool().query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND state = 'active'`,
    );
    if (Number(res.rows[0]?.cnt ?? 0) > 0) {
      return;
    }
    await new Promise((r) => setImmediate(r));
  }
  throw new Error("Timed out waiting for PostgreSQL lock contention");
}

async function createVerifiedAccount(email: string, fullName: string, role: "USER" | "ADMIN" = "USER") {
  await registerUser({ email, password: TEST_PASSWORD, fullName });
  const emailMsg = emailProvider.sent.filter((m) => m.to.toLowerCase() === email.toLowerCase()).pop();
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

describe("Phase 9 Auth & Suspension PostgreSQL Concurrency Guarantees", () => {
  beforeAll(async () => {
    setEmailProvider(emailProvider);
    await runMigrations();
  });

  beforeEach(() => {
    emailProvider.clear();
  });

  afterAll(async () => {
    await getPool().query(
      "DELETE FROM users WHERE email LIKE 'conc-test-%@example.com' AND id NOT IN (SELECT actor_user_id FROM admin_audit_logs)",
    );
    await closePool();
    await closeRedis();
  });

  it("Test A: Suspension wins against concurrent login — blocks login and leaves 0 active sessions", async () => {
    const adminId = await createVerifiedAccount(`conc-test-${RUN_ID}-a-admin@example.com`, "Conc Admin", "ADMIN");
    const email = `conc-test-${RUN_ID}-a-user@example.com`;
    const userId = await createVerifiedAccount(email, "Conc User A");

    const susLocked = createDeferred();
    const susRelease = createDeferred();

    const susPromise = updateUserRestriction(
      userId,
      { userId: adminId, role: "ADMIN" },
      {
        action: "SUSPEND",
        reason: "Concurrency Test A suspension",
        _syncHooks: {
          onUserLockAcquired: async () => {
            susLocked.resolve();
            await susRelease.promise;
          },
        },
      },
    );

    await susLocked.promise;

    // Start concurrent login -> waits on users FOR UPDATE after Argon2 verification
    const loginResultPromise = loginUser({ email, password: TEST_PASSWORD }).then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    await waitForLockContention();

    // Commit suspension first
    susRelease.resolve();
    await susPromise;

    const loginOutcome = await loginResultPromise;
    expect(loginOutcome.ok).toBe(false);
    if (!loginOutcome.ok) {
      expect((loginOutcome.error as { code?: string }).code).toBe("ACCOUNT_SUSPENDED");
    }

    const activeSessions = await getPool().query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
      [userId],
    );
    expect(Number(activeSessions.rows[0]!.cnt)).toBe(0);
  });

  it("Test B: Login wins against concurrent suspension — suspension revokes the newly created session", async () => {
    const adminId = await createVerifiedAccount(`conc-test-${RUN_ID}-b-admin@example.com`, "Conc Admin B", "ADMIN");
    const email = `conc-test-${RUN_ID}-b-user@example.com`;
    const userId = await createVerifiedAccount(email, "Conc User B");

    const loginBeforeCommit = createDeferred();
    const loginRelease = createDeferred();

    const loginPromise = loginUser({
      email,
      password: TEST_PASSWORD,
      _syncHooks: {
        onBeforeCommit: async () => {
          loginBeforeCommit.resolve();
          await loginRelease.promise;
        },
      },
    });

    await loginBeforeCommit.promise;

    // Start suspension -> blocks on users FOR UPDATE while login holds the lock
    const susPromise = updateUserRestriction(
      userId,
      { userId: adminId, role: "ADMIN" },
      { action: "SUSPEND", reason: "Concurrency Test B suspension" },
    );
    await waitForLockContention();

    // Commit login first, then suspension unblocks and revokes the new session
    loginRelease.resolve();
    const loginResult = await loginPromise;
    await susPromise;

    const sessionRow = await getPool().query<{ revoked_at: Date | null }>(
      "SELECT revoked_at FROM refresh_sessions WHERE hashed_token = $1",
      [hashToken(loginResult.refreshToken)],
    );
    expect(sessionRow.rows[0]?.revoked_at).not.toBeNull();

    await expect(
      refreshSession({ rawRefreshToken: loginResult.refreshToken }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("Test C: Suspension wins against concurrent refresh — rejects refresh and creates 0 replacement sessions", async () => {
    const adminId = await createVerifiedAccount(`conc-test-${RUN_ID}-c-admin@example.com`, "Conc Admin C", "ADMIN");
    const email = `conc-test-${RUN_ID}-c-user@example.com`;
    const userId = await createVerifiedAccount(email, "Conc User C");

    const loginRes = await loginUser({ email, password: TEST_PASSWORD });

    const susLocked = createDeferred();
    const susRelease = createDeferred();

    const susPromise = updateUserRestriction(
      userId,
      { userId: adminId, role: "ADMIN" },
      {
        action: "SUSPEND",
        reason: "Concurrency Test C suspension",
        _syncHooks: {
          onUserLockAcquired: async () => {
            susLocked.resolve();
            await susRelease.promise;
          },
        },
      },
    );

    await susLocked.promise;

    const refreshOutcomePromise = refreshSession({ rawRefreshToken: loginRes.refreshToken }).then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    await waitForLockContention();

    susRelease.resolve();
    await susPromise;

    const refreshOutcome = await refreshOutcomePromise;
    expect(refreshOutcome.ok).toBe(false);
    if (!refreshOutcome.ok) {
      expect((refreshOutcome.error as { statusCode?: number }).statusCode).toBe(401);
    }

    const sessions = await getPool().query<{ id: string; revoked_at: Date | null }>(
      "SELECT id, revoked_at FROM refresh_sessions WHERE user_id = $1",
      [userId],
    );
    expect(sessions.rows).toHaveLength(1);
    expect(sessions.rows[0]!.revoked_at).not.toBeNull();
  });

  it("Test D: Refresh wins against concurrent suspension — suspension revokes both old and replacement sessions", async () => {
    const adminId = await createVerifiedAccount(`conc-test-${RUN_ID}-d-admin@example.com`, "Conc Admin D", "ADMIN");
    const email = `conc-test-${RUN_ID}-d-user@example.com`;
    const userId = await createVerifiedAccount(email, "Conc User D");

    const loginRes = await loginUser({ email, password: TEST_PASSWORD });

    const refBeforeCommit = createDeferred();
    const refRelease = createDeferred();

    const refreshPromise = refreshSession({
      rawRefreshToken: loginRes.refreshToken,
      _syncHooks: {
        onBeforeCommit: async () => {
          refBeforeCommit.resolve();
          await refRelease.promise;
        },
      },
    });

    await refBeforeCommit.promise;

    const susPromise = updateUserRestriction(
      userId,
      { userId: adminId, role: "ADMIN" },
      { action: "SUSPEND", reason: "Concurrency Test D suspension" },
    );
    await waitForLockContention();

    refRelease.resolve();
    const refreshRes = await refreshPromise;
    await susPromise;

    const sessions = await getPool().query<{ hashed_token: string; revoked_at: Date | null }>(
      "SELECT hashed_token, revoked_at FROM refresh_sessions WHERE user_id = $1",
      [userId],
    );
    expect(sessions.rows).toHaveLength(2);
    expect(sessions.rows.every((r) => r.revoked_at !== null)).toBe(true);

    await expect(refreshSession({ rawRefreshToken: loginRes.refreshToken })).rejects.toMatchObject({ statusCode: 401 });
    await expect(refreshSession({ rawRefreshToken: refreshRes.refreshToken })).rejects.toMatchObject({ statusCode: 401 });
  });

  it("Test E: Concurrent refresh-token reuse — at most 1 rotates and reuse detection revokes token family", async () => {
    const email = `conc-test-${RUN_ID}-e-user@example.com`;
    const userId = await createVerifiedAccount(email, "Conc User E");

    const loginRes = await loginUser({ email, password: TEST_PASSWORD });

    const firstLocked = createDeferred();
    const releaseFirst = createDeferred();

    const p1 = refreshSession({
      rawRefreshToken: loginRes.refreshToken,
      _syncHooks: {
        onUserLockAcquired: async () => {
          firstLocked.resolve();
          await releaseFirst.promise;
        },
      },
    });

    await firstLocked.promise;

    const p2 = refreshSession({ rawRefreshToken: loginRes.refreshToken });
    await waitForLockContention();

    releaseFirst.resolve();

    const [r1, r2] = await Promise.allSettled([p1, p2]);
    expect(r1.status).toBe("fulfilled");
    expect(r2.status).toBe("rejected");
    if (r2.status === "rejected") {
      expect((r2.reason as { code?: string }).code).toBe("REFRESH_TOKEN_REUSE");
    }

    // Token-family reuse policy revoked the entire family including the replacement session
    const activeCount = await getPool().query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM refresh_sessions WHERE user_id = $1 AND revoked_at IS NULL",
      [userId],
    );
    expect(Number(activeCount.rows[0]!.cnt)).toBe(0);
  });

  it("Test F: Temporary suspension expiry allows fresh login while keeping old revoked sessions invalid", async () => {
    const adminId = await createVerifiedAccount(`conc-test-${RUN_ID}-f-admin@example.com`, "Conc Admin F", "ADMIN");
    const email = `conc-test-${RUN_ID}-f-user@example.com`;
    const userId = await createVerifiedAccount(email, "Conc User F");

    const login1 = await loginUser({ email, password: TEST_PASSWORD });

    await updateUserRestriction(
      userId,
      { userId: adminId, role: "ADMIN" },
      {
        action: "SUSPEND",
        reason: "Concurrency Test F temporary suspension",
        suspendedUntil: new Date(Date.now() + 3600_000).toISOString(),
      },
    );

    // Expire suspension deterministically in PostgreSQL
    await getPool().query(
      "UPDATE users SET suspended_until = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [userId],
    );

    // Old revoked refresh token MUST stay invalid
    await expect(refreshSession({ rawRefreshToken: login1.refreshToken })).rejects.toMatchObject({
      statusCode: 401,
    });

    // Fresh login succeeds after expiry
    const login2 = await loginUser({ email, password: TEST_PASSWORD });
    expect(login2.accessToken).toBeTruthy();

    // Independent deactivation still blocks access even with expired suspension
    await getPool().query("UPDATE users SET is_active = FALSE WHERE id = $1", [userId]);
    await expect(loginUser({ email, password: TEST_PASSWORD })).rejects.toMatchObject({
      code: "ACCOUNT_INACTIVE",
    });
  });
});
