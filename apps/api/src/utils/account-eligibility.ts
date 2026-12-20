import { AppError } from "../errors/app-error.js";

export interface AccountEligibilityRow {
  is_active: boolean;
  is_suspended: boolean;
  suspended_until: Date | null;
  db_now: Date;
}

export function isCurrentlySuspended(row: {
  is_suspended: boolean;
  suspended_until: Date | null;
  db_now: Date;
}): boolean {
  if (!row.is_suspended) {
    return false;
  }
  if (!row.suspended_until) {
    return true;
  }
  return row.suspended_until.getTime() > row.db_now.getTime();
}

export function isAccountEligible(row: AccountEligibilityRow): boolean {
  return row.is_active && !isCurrentlySuspended(row);
}

export function assertAccountEligible(
  row: AccountEligibilityRow | undefined,
  mode: "login" | "session",
): void {
  if (!row) {
    throw new AppError("Account is inactive or no longer exists", {
      statusCode: 401,
      code: "UNAUTHORIZED",
    });
  }

  if (!row.is_active) {
    if (mode === "login") {
      throw new AppError("This account has been deactivated", {
        statusCode: 403,
        code: "ACCOUNT_INACTIVE",
      });
    }
    throw new AppError("Account is inactive or no longer exists", {
      statusCode: 401,
      code: "UNAUTHORIZED",
    });
  }

  if (isCurrentlySuspended(row)) {
    if (mode === "login") {
      const untilText = row.suspended_until
        ? ` until ${row.suspended_until.toISOString()}`
        : "";
      throw new AppError(`This account is suspended${untilText}`, {
        statusCode: 403,
        code: "ACCOUNT_SUSPENDED",
      });
    }
    throw new AppError("Account is currently suspended", {
      statusCode: 401,
      code: "ACCOUNT_SUSPENDED",
    });
  }
}
