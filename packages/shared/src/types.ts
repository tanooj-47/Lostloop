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
