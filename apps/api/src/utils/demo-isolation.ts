import crypto from "node:crypto";
import type { UserRole } from "@lostloop/shared";
import { AppError } from "../errors/app-error.js";

function computeDemoUuid(key: string): string {
  const hex = crypto.createHash("sha256").update(`lostloop-demo:${key}`).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const DEMO_USER_IDS: readonly string[] = [
  computeDemoUuid("user:user_aarav"),
  computeDemoUuid("user:mod_meera"),
  computeDemoUuid("user:admin_vikram"),
  computeDemoUuid("user:user_ananya"),
  computeDemoUuid("user:user_rohan"),
  computeDemoUuid("user:user_priya"),
  computeDemoUuid("user:user_kabir"),
];

const DEMO_USER_ID_SET = new Set(DEMO_USER_IDS);

const DEMO_STAFF_USER_IDS = new Set([
  computeDemoUuid("user:mod_meera"),
  computeDemoUuid("user:admin_vikram"),
]);

const DEMO_STAFF_EMAILS = new Set([
  "meera.mod@demo.lostloop.local",
  "vikram.admin@demo.lostloop.local",
]);

export const PROTECTED_PRIMARY_DEMO_EMAILS = new Set([
  "aarav.user@demo.lostloop.local",
  "meera.mod@demo.lostloop.local",
  "vikram.admin@demo.lostloop.local",
]);

export function isDemoStaffAccount(userId: string, email: string): boolean {
  return DEMO_STAFF_USER_IDS.has(userId) || DEMO_STAFF_EMAILS.has(email.trim().toLowerCase());
}

export function isDemoSeedUserId(userId: string | null | undefined): boolean {
  return Boolean(userId && DEMO_USER_ID_SET.has(userId));
}

export function demoIsolationError(
  message = "Demo staff accounts are restricted to demonstration records and cannot access or modify real user data.",
): AppError {
  return new AppError(message, {
    statusCode: 403,
    code: "DEMO_ISOLATION_FORBIDDEN",
  });
}

export function assertDemoStaffAllowed(isDemoStaff: boolean | undefined, message?: string): void {
  if (isDemoStaff) {
    throw demoIsolationError(message);
  }
}

export function canActAsStaffOnTarget(
  actor: { userId: string; role: UserRole; isDemoStaff?: boolean } | null | undefined,
  ...targetUserIds: Array<string | null | undefined>
): boolean {
  if (!actor || (actor.role !== "ADMIN" && actor.role !== "MODERATOR")) {
    return false;
  }
  if (!actor.isDemoStaff) {
    return true;
  }
  const present = targetUserIds.filter((id): id is string => Boolean(id));
  return present.length > 0 && present.every((id) => isDemoSeedUserId(id));
}
