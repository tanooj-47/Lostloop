export interface ApiErrorDetail {
  field?: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    details?: ApiErrorDetail[];
    requestId?: string;
  };
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  requestId?: string;
}

export type DependencyStatus = "up" | "down" | "unknown";

export interface DependencyCheck {
  status: DependencyStatus;
  latencyMs?: number;
  details?: string;
}

export interface HealthReport {
  status: "ok" | "degraded";
  service: string;
  version: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
  checks: {
    database: DependencyCheck & {
      extensions?: {
        vector: boolean;
        postgis: boolean;
      };
    };
    redis: DependencyCheck;
  };
}

export type UserRole = "USER" | "MODERATOR" | "ADMIN";

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  avatarUrl: string | null;
  role: UserRole;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionData {
  accessToken: string;
  expiresInSeconds: number;
  user: UserProfile;
}

export interface MessageResponse {
  message: string;
}
