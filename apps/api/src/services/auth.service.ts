import crypto from "node:crypto";
import type { PoolClient } from "pg";
import type { UserProfile, UserRole } from "@lostloop/shared";
import { getEnv } from "../config/env.js";
import { getPool } from "../db/pool.js";
import { AppError } from "../errors/app-error.js";
import { assertAccountEligible, isAccountEligible } from "../utils/account-eligibility.js";
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  normalizeEmail,
  signAccessToken,
  verifyPassword,
} from "../utils/crypto.js";
import { getEmailProvider } from "./email/index.js";
import { buildPasswordResetEmail, buildVerificationEmail } from "./email/templates.js";

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  avatar_url: string | null;
  role: UserRole;
  email_verified_at: Date | null;
  is_active: boolean;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const USER_PROFILE_COLUMNS = `
  id, email, full_name, avatar_url, role, email_verified_at,
  is_active, last_login_at, created_at, updated_at
`;

function mapUserRow(row: Omit<UserRow, "password_hash">): UserProfile {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    avatarUrl: row.avatar_url,
    role: row.role,
    emailVerified: row.email_verified_at !== null,
    emailVerifiedAt: row.email_verified_at ? row.email_verified_at.toISOString() : null,
    isActive: row.is_active,
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function registerUser(input: {
  email: string;
  password: string;
  fullName: string;
}): Promise<UserProfile> {
  const pool = getPool();
  const client = await pool.connect();
  const email = normalizeEmail(input.email);
  if (email.endsWith("@demo.lostloop.local")) {
    throw new AppError("This email domain is reserved for demonstration accounts", {
      statusCode: 400,
      code: "RESERVED_DEMO_EMAIL",
    });
  }
  const fullName = input.fullName.trim();
  const passwordHash = await hashPassword(input.password);
  const rawVerificationToken = generateOpaqueToken();
  const hashedVerificationToken = hashToken(rawVerificationToken);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  let createdUser: UserProfile;

  try {
    await client.query("BEGIN");

    const existing = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE email = $1",
      [email],
    );
    if (existing.rows.length > 0) {
      throw new AppError("An account with this email already exists", {
        statusCode: 409,
        code: "EMAIL_ALREADY_EXISTS",
      });
    }

    const userRes = await client.query<Omit<UserRow, "password_hash">>(
      `INSERT INTO users (email, password_hash, full_name, role)
       VALUES ($1, $2, $3, 'USER')
       RETURNING ${USER_PROFILE_COLUMNS}`,
      [email, passwordHash, fullName],
    );

    const row = userRes.rows[0];
    if (!row) {
      throw new Error("Failed to insert user record");
    }
    createdUser = mapUserRow(row);

    await client.query(
      `INSERT INTO email_verification_tokens (user_id, hashed_token, expires_at)
       VALUES ($1, $2, $3)`,
      [createdUser.id, hashedVerificationToken, expiresAt],
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await getEmailProvider().sendEmail(
    buildVerificationEmail({
      to: createdUser.email,
      fullName: createdUser.fullName,
      rawToken: rawVerificationToken,
    }),
  );

  return createdUser;
}

export async function verifyEmail(rawToken: string): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  const hashedToken = hashToken(rawToken);

  try {
    await client.query("BEGIN");

    const tokenRes = await client.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, consumed_at
       FROM email_verification_tokens
       WHERE hashed_token = $1
       FOR UPDATE`,
      [hashedToken],
    );

    const tokenRow = tokenRes.rows[0];
    if (!tokenRow) {
      throw new AppError("Invalid verification token", {
        statusCode: 400,
        code: "INVALID_VERIFICATION_TOKEN",
      });
    }

    if (tokenRow.consumed_at !== null) {
      throw new AppError("Verification token has already been used", {
        statusCode: 400,
        code: "VERIFICATION_TOKEN_USED",
      });
    }

    if (tokenRow.expires_at.getTime() <= Date.now()) {
      throw new AppError("Verification token has expired", {
        statusCode: 400,
        code: "VERIFICATION_TOKEN_EXPIRED",
      });
    }

    await client.query(
      "UPDATE email_verification_tokens SET consumed_at = NOW() WHERE id = $1",
      [tokenRow.id],
    );

    await client.query(
      "UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1",
      [tokenRow.user_id],
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function resendVerificationEmail(rawEmail: string): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  const email = normalizeEmail(rawEmail);

  let targetUser: { id: string; email: string; full_name: string } | null = null;
  const rawToken = generateOpaqueToken();
  const hashedToken = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      email: string;
      full_name: string;
      email_verified_at: Date | null;
      is_active: boolean;
      is_suspended: boolean;
      suspended_until: Date | null;
      db_now: Date;
    }>(
      `SELECT id, email, full_name, email_verified_at, is_active, is_suspended, suspended_until, NOW() AS db_now
       FROM users
       WHERE email = $1`,
      [email],
    );

    const user = userRes.rows[0];
    if (user && isAccountEligible(user) && user.email_verified_at === null) {
      await client.query(
        `UPDATE email_verification_tokens
         SET consumed_at = NOW()
         WHERE user_id = $1 AND consumed_at IS NULL`,
        [user.id],
      );

      await client.query(
        `INSERT INTO email_verification_tokens (user_id, hashed_token, expires_at)
         VALUES ($1, $2, $3)`,
        [user.id, hashedToken, expiresAt],
      );

      targetUser = { id: user.id, email: user.email, full_name: user.full_name };
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (targetUser) {
    await getEmailProvider().sendEmail(
      buildVerificationEmail({
        to: targetUser.email,
        fullName: targetUser.full_name,
        rawToken,
      }),
    );
  }
}

// Precomputed Argon2id dummy hash used to equalize login timing when an email is not registered.
const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export interface TransactionSyncHooks {
  onUserLockAcquired?: (client: PoolClient) => Promise<void>;
  onBeforeCommit?: (client: PoolClient) => Promise<void>;
}

export async function loginUser(input: {
  email: string;
  password: string;
  userAgent?: string;
  ipAddress?: string;
  _syncHooks?: TransactionSyncHooks;
}): Promise<{
  accessToken: string;
  expiresInSeconds: number;
  refreshToken: string;
  user: UserProfile;
}> {
  const pool = getPool();
  const env = getEnv();
  const email = normalizeEmail(input.email);

  // 1. Preliminary unlocked lookup + expensive Argon2id verification outside DB lock
  const prelimRes = await pool.query<{ id: string; password_hash: string }>(
    `SELECT id, password_hash FROM users WHERE email = $1`,
    [email],
  );
  const prelimRow = prelimRes.rows[0];

  if (!prelimRow) {
    await verifyPassword(DUMMY_PASSWORD_HASH, input.password);
    throw new AppError("Invalid email or password", {
      statusCode: 401,
      code: "INVALID_CREDENTIALS",
    });
  }

  const passwordValid = await verifyPassword(prelimRow.password_hash, input.password);
  if (!passwordValid) {
    throw new AppError("Invalid email or password", {
      statusCode: 401,
      code: "INVALID_CREDENTIALS",
    });
  }

  const rawRefreshToken = generateOpaqueToken();
  const hashedRefreshToken = hashToken(rawRefreshToken);
  const familyId = crypto.randomUUID();
  const refreshExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

  const client = await pool.connect();
  let updatedUser: UserProfile;

  try {
    await client.query("BEGIN");

    // 2. Lock user row FIRST as the serialization point
    const lockedRes = await client.query<
      UserRow & { is_suspended: boolean; suspended_until: Date | null; db_now: Date }
    >(
      `SELECT ${USER_PROFILE_COLUMNS}, password_hash, is_suspended, suspended_until, NOW() AS db_now
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [prelimRow.id],
    );
    const lockedUser = lockedRes.rows[0];
    if (!lockedUser || lockedUser.password_hash !== prelimRow.password_hash) {
      throw new AppError("Invalid email or password", {
        statusCode: 401,
        code: "INVALID_CREDENTIALS",
      });
    }

    if (input._syncHooks?.onUserLockAcquired) {
      await input._syncHooks.onUserLockAcquired(client);
    }

    // 3. Revalidate eligibility & verification under the user lock
    assertAccountEligible(lockedUser, "login");

    if (!lockedUser.email_verified_at) {
      throw new AppError("Please verify your email address before signing in", {
        statusCode: 403,
        code: "EMAIL_NOT_VERIFIED",
      });
    }

    // 4. Insert refresh session & update activity only after locked revalidation
    await client.query(
      `INSERT INTO refresh_sessions (user_id, token_family_id, hashed_token, expires_at, user_agent, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        lockedUser.id,
        familyId,
        hashedRefreshToken,
        refreshExpiresAt,
        input.userAgent ?? null,
        input.ipAddress ?? null,
      ],
    );

    const updatedRes = await client.query<Omit<UserRow, "password_hash">>(
      `UPDATE users SET last_login_at = NOW(), last_activity_at = NOW() WHERE id = $1 RETURNING ${USER_PROFILE_COLUMNS}`,
      [lockedUser.id],
    );
    const updatedRow = updatedRes.rows[0];
    if (!updatedRow) {
      throw new Error("Failed to update user last_login_at");
    }
    updatedUser = mapUserRow(updatedRow);

    if (input._syncHooks?.onBeforeCommit) {
      await input._syncHooks.onBeforeCommit(client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const { token: accessToken, expiresInSeconds } = signAccessToken(updatedUser.id, updatedUser.role);

  return {
    accessToken,
    expiresInSeconds,
    refreshToken: rawRefreshToken,
    user: updatedUser,
  };
}

export async function refreshSession(input: {
  rawRefreshToken: string;
  userAgent?: string;
  ipAddress?: string;
  _syncHooks?: TransactionSyncHooks;
}): Promise<{
  accessToken: string;
  expiresInSeconds: number;
  refreshToken: string;
  user: UserProfile;
}> {
  const pool = getPool();
  const env = getEnv();
  const hashedToken = hashToken(input.rawRefreshToken);

  // 1. Preliminary unlocked lookup only to identify user_id for user-first locking
  const prelimSessionRes = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM refresh_sessions WHERE hashed_token = $1`,
    [hashedToken],
  );
  const prelimSession = prelimSessionRes.rows[0];
  if (!prelimSession) {
    throw new AppError("Invalid refresh token", {
      statusCode: 401,
      code: "INVALID_REFRESH_TOKEN",
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 2. Lock user row FIRST as the serialization point
    const userRes = await client.query<
      Omit<UserRow, "password_hash"> & {
        is_suspended: boolean;
        suspended_until: Date | null;
        db_now: Date;
      }
    >(
      `SELECT ${USER_PROFILE_COLUMNS}, is_suspended, suspended_until, NOW() AS db_now
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [prelimSession.user_id],
    );
    const userRow = userRes.rows[0];
    if (!userRow) {
      throw new AppError("Account is inactive or no longer exists", {
        statusCode: 401,
        code: "UNAUTHORIZED",
      });
    }

    if (input._syncHooks?.onUserLockAcquired) {
      await input._syncHooks.onUserLockAcquired(client);
    }

    // 3. Re-read & lock the refresh_sessions row AFTER user lock
    const sessionRes = await client.query<{
      id: string;
      user_id: string;
      token_family_id: string;
      expires_at: Date;
      revoked_at: Date | null;
    }>(
      `SELECT id, user_id, token_family_id, expires_at, revoked_at
       FROM refresh_sessions
       WHERE hashed_token = $1
       FOR UPDATE`,
      [hashedToken],
    );

    const session = sessionRes.rows[0];
    if (!session || session.user_id !== userRow.id) {
      throw new AppError("Invalid refresh token", {
        statusCode: 401,
        code: "INVALID_REFRESH_TOKEN",
      });
    }

    if (session.revoked_at !== null) {
      await client.query(
        `UPDATE refresh_sessions
         SET revoked_at = COALESCE(revoked_at, NOW())
         WHERE token_family_id = $1`,
        [session.token_family_id],
      );
      await client.query("COMMIT");
      throw new AppError("Refresh token reuse detected. Session has been revoked.", {
        statusCode: 401,
        code: "REFRESH_TOKEN_REUSE",
      });
    }

    if (session.expires_at.getTime() <= userRow.db_now.getTime()) {
      await client.query(
        "UPDATE refresh_sessions SET revoked_at = NOW() WHERE id = $1",
        [session.id],
      );
      await client.query("COMMIT");
      throw new AppError("Refresh token has expired", {
        statusCode: 401,
        code: "REFRESH_TOKEN_EXPIRED",
      });
    }

    // 4. Revalidate account eligibility under the user lock
    assertAccountEligible(userRow, "session");

    // 5. Rotate atomically
    const newRawToken = generateOpaqueToken();
    const newHashedToken = hashToken(newRawToken);
    const newExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

    const insertedRes = await client.query<{ id: string }>(
      `INSERT INTO refresh_sessions (user_id, token_family_id, hashed_token, expires_at, user_agent, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        userRow.id,
        session.token_family_id,
        newHashedToken,
        newExpiresAt,
        input.userAgent ?? null,
        input.ipAddress ?? null,
      ],
    );
    const newSessionId = insertedRes.rows[0]?.id ?? null;

    await client.query(
      `UPDATE refresh_sessions
       SET revoked_at = NOW(), last_used_at = NOW(), replaced_by_id = $1
       WHERE id = $2`,
      [newSessionId, session.id],
    );

    if (input._syncHooks?.onBeforeCommit) {
      await input._syncHooks.onBeforeCommit(client);
    }

    await client.query("COMMIT");

    const user = mapUserRow(userRow);
    const { token: accessToken, expiresInSeconds } = signAccessToken(user.id, user.role);

    return {
      accessToken,
      expiresInSeconds,
      refreshToken: newRawToken,
      user,
    };
  } catch (err) {
    if (err instanceof AppError && (err.code === "REFRESH_TOKEN_REUSE" || err.code === "REFRESH_TOKEN_EXPIRED")) {
      throw err;
    }
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function logoutSession(
  rawRefreshToken: string | undefined,
  options?: { _syncHooks?: TransactionSyncHooks },
): Promise<void> {
  if (!rawRefreshToken || !rawRefreshToken.trim()) {
    return;
  }

  const pool = getPool();
  const hashedToken = hashToken(rawRefreshToken);

  // 1. Preliminary unlocked lookup only to identify user_id for user-first locking
  const prelimRes = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM refresh_sessions WHERE hashed_token = $1`,
    [hashedToken],
  );
  const prelim = prelimRes.rows[0];
  if (!prelim) {
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 2. Lock user row FIRST as the serialization point
    const userRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
      [prelim.user_id],
    );
    const lockedUser = userRes.rows[0];
    if (!lockedUser) {
      await client.query("COMMIT");
      return;
    }

    if (options?._syncHooks?.onUserLockAcquired) {
      await options._syncHooks.onUserLockAcquired(client);
    }

    // 3. Re-read & lock the supplied refresh_sessions row AFTER user lock
    const sessionRes = await client.query<{
      id: string;
      user_id: string;
      token_family_id: string;
    }>(
      `SELECT id, user_id, token_family_id
       FROM refresh_sessions
       WHERE hashed_token = $1
       FOR UPDATE`,
      [hashedToken],
    );
    const session = sessionRes.rows[0];
    if (session && session.user_id === lockedUser.id) {
      // 4. Revoke the session and any active replacement descendants in its token family
      // without touching unrelated session families or triggering reuse alerts.
      await client.query(
        `UPDATE refresh_sessions
         SET revoked_at = COALESCE(revoked_at, NOW())
         WHERE user_id = $1
           AND token_family_id = $2
           AND revoked_at IS NULL`,
        [lockedUser.id, session.token_family_id],
      );
    }

    if (options?._syncHooks?.onBeforeCommit) {
      await options._syncHooks.onBeforeCommit(client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function logoutAllSessions(
  userId: string,
  options?: { _syncHooks?: TransactionSyncHooks },
): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // 1. Lock user row FIRST as the serialization point
    const userRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const lockedUser = userRes.rows[0];
    if (!lockedUser) {
      await client.query("COMMIT");
      return;
    }

    if (options?._syncHooks?.onUserLockAcquired) {
      await options._syncHooks.onUserLockAcquired(client);
    }

    // 2. Revoke every currently active refresh session belonging to this user
    await client.query(
      `UPDATE refresh_sessions
       SET revoked_at = COALESCE(revoked_at, NOW())
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [lockedUser.id],
    );

    if (options?._syncHooks?.onBeforeCommit) {
      await options._syncHooks.onBeforeCommit(client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function requestPasswordReset(rawEmail: string): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  const email = normalizeEmail(rawEmail);

  let targetUser: { email: string; full_name: string } | null = null;
  const rawToken = generateOpaqueToken();
  const hashedToken = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

  try {
    await client.query("BEGIN");

    const userRes = await client.query<{
      id: string;
      email: string;
      full_name: string;
      is_active: boolean;
      is_suspended: boolean;
      suspended_until: Date | null;
      db_now: Date;
    }>(
      `SELECT id, email, full_name, is_active, is_suspended, suspended_until, NOW() AS db_now
       FROM users
       WHERE email = $1`,
      [email],
    );

    const user = userRes.rows[0];
    if (user && isAccountEligible(user)) {
      await client.query(
        `UPDATE password_reset_tokens
         SET consumed_at = NOW()
         WHERE user_id = $1 AND consumed_at IS NULL`,
        [user.id],
      );

      await client.query(
        `INSERT INTO password_reset_tokens (user_id, hashed_token, expires_at)
         VALUES ($1, $2, $3)`,
        [user.id, hashedToken, expiresAt],
      );

      targetUser = { email: user.email, full_name: user.full_name };
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  if (targetUser) {
    await getEmailProvider().sendEmail(
      buildPasswordResetEmail({
        to: targetUser.email,
        fullName: targetUser.full_name,
        rawToken,
      }),
    );
  }
}

export interface ResetPasswordSyncHooks extends TransactionSyncHooks {
  onTokenLockAcquired?: (client: PoolClient) => Promise<void>;
}

export async function resetPassword(input: {
  rawToken: string;
  newPassword: string;
  _syncHooks?: ResetPasswordSyncHooks;
}): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();
  const hashedToken = hashToken(input.rawToken);
  const newPasswordHash = await hashPassword(input.newPassword);

  try {
    await client.query("BEGIN");

    const tokenRes = await client.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      consumed_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, consumed_at
       FROM password_reset_tokens
       WHERE hashed_token = $1
       FOR UPDATE`,
      [hashedToken],
    );

    const tokenRow = tokenRes.rows[0];
    if (!tokenRow) {
      throw new AppError("Invalid password reset token", {
        statusCode: 400,
        code: "INVALID_RESET_TOKEN",
      });
    }

    if (input._syncHooks?.onTokenLockAcquired) {
      await input._syncHooks.onTokenLockAcquired(client);
    }

    if (tokenRow.consumed_at !== null) {
      throw new AppError("Password reset token has already been used", {
        statusCode: 400,
        code: "RESET_TOKEN_USED",
      });
    }

    if (tokenRow.expires_at.getTime() <= Date.now()) {
      throw new AppError("Password reset token has expired", {
        statusCode: 400,
        code: "RESET_TOKEN_EXPIRED",
      });
    }

    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [tokenRow.user_id]);

    if (input._syncHooks?.onUserLockAcquired) {
      await input._syncHooks.onUserLockAcquired(client);
    }

    await client.query(
      "UPDATE users SET password_hash = $1 WHERE id = $2",
      [newPasswordHash, tokenRow.user_id],
    );

    await client.query(
      "UPDATE password_reset_tokens SET consumed_at = NOW() WHERE id = $1",
      [tokenRow.id],
    );

    await client.query(
      `UPDATE refresh_sessions
       SET revoked_at = COALESCE(revoked_at, NOW())
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [tokenRow.user_id],
    );

    if (input._syncHooks?.onBeforeCommit) {
      await input._syncHooks.onBeforeCommit(client);
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getUserProfileById(userId: string): Promise<UserProfile> {
  const pool = getPool();
  const res = await pool.query<Omit<UserRow, "password_hash">>(
    `SELECT ${USER_PROFILE_COLUMNS} FROM users WHERE id = $1`,
    [userId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError("User not found", {
      statusCode: 404,
      code: "USER_NOT_FOUND",
    });
  }
  return mapUserRow(row);
}

export async function updateUserProfile(
  userId: string,
  input: { fullName?: string; avatarUrl?: string | null },
): Promise<UserProfile> {
  const pool = getPool();
  const updates: string[] = [];
  const values: unknown[] = [];

  if (input.fullName !== undefined) {
    values.push(input.fullName.trim());
    updates.push(`full_name = $${values.length}`);
  }

  if (input.avatarUrl !== undefined) {
    values.push(input.avatarUrl);
    updates.push(`avatar_url = $${values.length}`);
  }

  values.push(userId);
  const res = await pool.query<Omit<UserRow, "password_hash">>(
    `UPDATE users
     SET ${updates.join(", ")}
     WHERE id = $${values.length}
     RETURNING ${USER_PROFILE_COLUMNS}`,
    values,
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError("User not found", {
      statusCode: 404,
      code: "USER_NOT_FOUND",
    });
  }
  return mapUserRow(row);
}
