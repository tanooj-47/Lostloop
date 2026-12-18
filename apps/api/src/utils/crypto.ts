import crypto from "node:crypto";
import argon2 from "argon2";
import jwt, { type SignOptions } from "jsonwebtoken";
import type { UserRole } from "@lostloop/shared";
import { getEnv } from "../config/env.js";

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  type: "access";
}

export function signAccessToken(userId: string, role: UserRole): {
  token: string;
  expiresInSeconds: number;
} {
  const env = getEnv();
  const payload: AccessTokenPayload = {
    sub: userId,
    role,
    type: "access",
  };

  const options: SignOptions = {
    algorithm: "HS256",
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions["expiresIn"],
  };
  const token = jwt.sign(payload, env.JWT_ACCESS_SECRET, options);
  const decoded = jwt.decode(token) as { exp?: number; iat?: number } | null;
  const expiresInSeconds =
    decoded?.exp && decoded?.iat ? Math.max(decoded.exp - decoded.iat, 1) : 900;

  return { token, expiresInSeconds };
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const env = getEnv();
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: ["HS256"],
  }) as Partial<AccessTokenPayload>;
  if (
    typeof decoded.sub !== "string" ||
    decoded.type !== "access" ||
    (decoded.role !== "USER" && decoded.role !== "MODERATOR" && decoded.role !== "ADMIN")
  ) {
    throw new Error("Invalid access token payload");
  }
  return {
    sub: decoded.sub,
    role: decoded.role,
    type: "access",
  };
}
