import type { UserRole } from "@lostloop/shared";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      auth?: {
        userId: string;
        role: UserRole;
        isDemoStaff?: boolean;
      };
    }
  }
}

export {};
