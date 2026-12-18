import type { ApiErrorResponse, ApiSuccessResponse } from "@lostloop/shared";

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000/api/v1";

export function resolveApiAssetUrl(pathOrUrl: string): string {
  if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
    return pathOrUrl;
  }
  const baseOrigin = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
  return `${baseOrigin}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Array<{ field?: string; message: string }>;

  constructor(
    message: string,
    status: number,
    code: string,
    details?: Array<{ field?: string; message: string }>,
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getCookieValue(name: string): string | null {
  const cookies = document.cookie ? document.cookie.split(";") : [];
  for (const cookie of cookies) {
    const [rawKey, ...rest] = cookie.trim().split("=");
    if (rawKey === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

export async function ensureCsrfToken(): Promise<string | null> {
  const existing = getCookieValue("lostloop_csrf_token");
  if (existing) {
    return existing;
  }

  try {
    const res = await fetch(`${API_BASE_URL}/auth/csrf`, {
      method: "GET",
      credentials: "include",
    });
    if (!res.ok) {
      return null;
    }
    const body = (await res.json()) as ApiSuccessResponse<{ csrfToken: string }>;
    return body.data?.csrfToken ?? getCookieValue("lostloop_csrf_token");
  } catch {
    return null;
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
    body?: unknown;
    accessToken?: string | null;
    withCsrf?: boolean;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (options.accessToken) {
    headers["Authorization"] = `Bearer ${options.accessToken}`;
  }

  if (options.withCsrf) {
    const csrfToken = await ensureCsrfToken();
    if (csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    credentials: "include",
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const json = (await response.json()) as ApiSuccessResponse<T> | ApiErrorResponse;

  if (!response.ok || !json.success) {
    const errPayload = !json.success ? json.error : undefined;
    throw new ApiClientError(
      errPayload?.message ?? `Request failed with status ${response.status}`,
      response.status,
      errPayload?.code ?? "REQUEST_FAILED",
      errPayload?.details,
    );
  }

  return json.data;
}

export async function apiUpload<T>(
  path: string,
  formData: FormData,
  accessToken: string | null,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (accessToken) {
    headers["Authorization"] = `Bearer ${accessToken}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers,
    credentials: "include",
    body: formData,
  });

  const json = (await response.json()) as ApiSuccessResponse<T> | ApiErrorResponse;
  if (!response.ok || !json.success) {
    const errPayload = !json.success ? json.error : undefined;
    throw new ApiClientError(
      errPayload?.message ?? `Upload failed with status ${response.status}`,
      response.status,
      errPayload?.code ?? "UPLOAD_FAILED",
      errPayload?.details,
    );
  }

  return json.data;
}
