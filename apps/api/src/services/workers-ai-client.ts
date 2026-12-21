import { getEnv } from "../config/env.js";
import { logger } from "../config/logger.js";
import type { AiClient, EmbeddingResult, TextEmbeddingInput } from "./ai-client.js";

export type WorkersAiErrorCode =
  | "CONFIG_ERROR"
  | "AUTH_ERROR"
  | "RATE_LIMITED"
  | "VALIDATION_ERROR"
  | "TIMEOUT"
  | "TRANSIENT_ERROR"
  | "INVALID_RESPONSE";

export class WorkersAiError extends Error {
  readonly code: WorkersAiErrorCode;
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    opts: {
      code: WorkersAiErrorCode;
      statusCode?: number;
      retryable: boolean;
      retryAfterMs?: number;
      cause?: unknown;
    },
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "WorkersAiError";
    this.code = opts.code;
    this.statusCode = opts.statusCode;
    this.retryable = opts.retryable;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

const GENERIC_BOILERPLATE_RE =
  /\b(lost\s+item|found\s+item|lost\s+my|found\s+a|found\s+an|please\s+help|if\s+found|reward\s+offered)\b/gi;

const SUPPORTED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function preprocessReportText(text: string): string {
  const cleaned = text.replace(GENERIC_BOILERPLATE_RE, " ").replace(/\s+/g, " ").trim();
  return cleaned || text.trim();
}

export function composeReportText(input: TextEmbeddingInput): string {
  const parts = [input.title.trim()];
  const desc = input.description.trim();
  if (desc) {
    parts.push(desc);
  }
  parts.push(`category ${input.category.toLowerCase().replace(/_/g, " ")}`);
  if (input.itemBrand && input.itemBrand.trim()) {
    parts.push(`brand ${input.itemBrand.trim()}`);
  }
  if (input.itemColor && input.itemColor.trim()) {
    parts.push(`color ${input.itemColor.trim()}`);
  }
  return preprocessReportText(parts.join(" . "));
}

export function l2NormalizeVector(vector: number[], expectedDims: number): number[] {
  if (!Array.isArray(vector) || vector.length !== expectedDims) {
    throw new WorkersAiError(
      `Expected ${expectedDims} embedding dimensions, got ${Array.isArray(vector) ? vector.length : 0}`,
      { code: "INVALID_RESPONSE", retryable: false },
    );
  }
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    const val = vector[i]!;
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new WorkersAiError(`Embedding contains non-finite value at index ${i}`, {
        code: "INVALID_RESPONSE",
        retryable: false,
      });
    }
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) {
    throw new WorkersAiError("Embedding vector has zero norm", {
      code: "INVALID_RESPONSE",
      retryable: false,
    });
  }
  return vector.map((v) => v / norm);
}

export interface WorkersAiClientOptions {
  accountId?: string;
  apiToken?: string;
  model?: string;
  modelVersion?: string;
  dimensions?: number;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxImageSizeBytes?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null): number | undefined {
  if (!headerVal) return undefined;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(30_000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.min(30_000, dateMs - Date.now()));
  }
  return undefined;
}

export class WorkersAiClient implements AiClient {
  private readonly accountId: string;
  private readonly apiToken: string;
  private readonly model: string;
  private readonly modelVersion: string;
  private readonly dimensions: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxImageSizeBytes: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options?: WorkersAiClientOptions) {
    const env = getEnv();
    this.accountId = (options?.accountId ?? env.CLOUDFLARE_ACCOUNT_ID).trim();
    this.apiToken = (options?.apiToken ?? env.CLOUDFLARE_API_TOKEN).trim();
    this.model = options?.model ?? env.AI_WORKERS_MODEL;
    this.modelVersion = options?.modelVersion ?? env.AI_WORKERS_MODEL_VERSION;
    this.dimensions = options?.dimensions ?? env.AI_EMBEDDING_DIMENSIONS;
    this.timeoutMs = options?.timeoutMs ?? env.AI_REQUEST_TIMEOUT_MS;
    this.maxRetries = options?.maxRetries ?? 3;
    this.baseDelayMs = options?.baseDelayMs ?? 500;
    this.maxImageSizeBytes = options?.maxImageSizeBytes ?? env.MAX_IMAGE_SIZE_BYTES;
    this.fetchFn = options?.fetchFn ?? fetch;
    this.sleepFn = options?.sleepFn ?? defaultSleep;

    if (!this.accountId || !this.apiToken) {
      throw new WorkersAiError(
        "CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required for WorkersAiClient",
        { code: "CONFIG_ERROR", retryable: false },
      );
    }
  }

  async embedText(input: TextEmbeddingInput, signal?: AbortSignal): Promise<EmbeddingResult> {
    const composed = composeReportText(input);
    if (!composed) {
      throw new WorkersAiError("Input text must not be empty", {
        code: "VALIDATION_ERROR",
        retryable: false,
      });
    }

    return this.requestEmbedding(
      {
        input: [composed],
        dimensions: this.dimensions,
      },
      "TEXT",
      signal,
    );
  }

  async embedImage(buffer: Buffer, mimeType: string, signal?: AbortSignal): Promise<EmbeddingResult> {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new WorkersAiError("Image payload is empty", {
        code: "VALIDATION_ERROR",
        retryable: false,
      });
    }
    if (!SUPPORTED_IMAGE_MIMES.has(mimeType)) {
      throw new WorkersAiError(`Unsupported image MIME type: ${mimeType}`, {
        code: "VALIDATION_ERROR",
        retryable: false,
      });
    }
    if (buffer.length > this.maxImageSizeBytes) {
      throw new WorkersAiError(
        `Image size (${buffer.length} bytes) exceeds limit (${this.maxImageSizeBytes} bytes)`,
        { code: "VALIDATION_ERROR", retryable: false },
      );
    }

    const dataUri = `data:${mimeType};base64,${buffer.toString("base64")}`;
    return this.requestEmbedding(
      {
        messages: [
          [
            {
              role: "user",
              content: [{ type: "image_url", image_url: { url: dataUri } }],
            },
          ],
        ],
        dimensions: this.dimensions,
      },
      "IMAGE",
      signal,
    );
  }

  private async requestEmbedding(
    payload: Record<string, unknown>,
    modality: "TEXT" | "IMAGE",
    externalSignal?: AbortSignal,
  ): Promise<EmbeddingResult> {
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`;
    let lastError: WorkersAiError | null = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (externalSignal?.aborted) {
        throw new WorkersAiError("Workers AI request cancelled", {
          code: "TIMEOUT",
          retryable: false,
        });
      }

      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (res.status === 401 || res.status === 403) {
          throw new WorkersAiError(`Workers AI authentication failed (${res.status})`, {
            code: "AUTH_ERROR",
            statusCode: res.status,
            retryable: false,
          });
        }
        if (res.status === 400 || res.status === 404 || res.status === 422) {
          throw new WorkersAiError(`Workers AI rejected request (${res.status})`, {
            code: "VALIDATION_ERROR",
            statusCode: res.status,
            retryable: false,
          });
        }
        if (res.status === 429) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
          throw new WorkersAiError("Workers AI rate limit exceeded (429)", {
            code: "RATE_LIMITED",
            statusCode: 429,
            retryable: true,
            retryAfterMs,
          });
        }
        if (res.status >= 500) {
          throw new WorkersAiError(`Workers AI server error (${res.status})`, {
            code: "TRANSIENT_ERROR",
            statusCode: res.status,
            retryable: true,
          });
        }
        if (!res.ok) {
          throw new WorkersAiError(`Workers AI unexpected status (${res.status})`, {
            code: "TRANSIENT_ERROR",
            statusCode: res.status,
            retryable: false,
          });
        }

        let rawBody: unknown;
        try {
          rawBody = await res.json();
        } catch (err) {
          throw new WorkersAiError("Workers AI returned invalid JSON", {
            code: "INVALID_RESPONSE",
            retryable: false,
            cause: err,
          });
        }

        const bodyObj = rawBody as {
          success?: boolean;
          errors?: Array<{ message?: string }>;
          result?: { data?: Array<{ embedding?: number[] }> };
          data?: Array<{ embedding?: number[] }>;
        };

        if (bodyObj?.success === false) {
          const msg = bodyObj.errors?.[0]?.message ?? "Cloudflare API returned success=false";
          throw new WorkersAiError(`Workers AI API error: ${msg}`, {
            code: "INVALID_RESPONSE",
            retryable: false,
          });
        }

        const resultObj = bodyObj?.result ?? bodyObj;
        const rawEmbedding = resultObj?.data?.[0]?.embedding;
        if (!Array.isArray(rawEmbedding)) {
          throw new WorkersAiError("Workers AI response missing data[0].embedding", {
            code: "INVALID_RESPONSE",
            retryable: false,
          });
        }

        const normalized = l2NormalizeVector(rawEmbedding, this.dimensions);
        return {
          provider: "cloudflare_workers_ai",
          model: this.model,
          modelVersion: this.modelVersion,
          dimensions: this.dimensions,
          vector: normalized,
        };
      } catch (err) {
        const classified =
          err instanceof WorkersAiError
            ? err
            : (err as Error)?.name === "AbortError"
              ? new WorkersAiError(`Workers AI request timed out after ${this.timeoutMs}ms`, {
                  code: "TIMEOUT",
                  retryable: !externalSignal?.aborted,
                  cause: err,
                })
              : new WorkersAiError(
                  `Workers AI network error: ${err instanceof Error ? err.message : "unknown"}`,
                  { code: "TRANSIENT_ERROR", retryable: true, cause: err },
                );

        lastError = classified;
        if (!classified.retryable || attempt >= this.maxRetries) {
          logger.warn(
            {
              modality,
              model: this.model,
              attempt,
              code: classified.code,
              statusCode: classified.statusCode,
            },
            classified.message,
          );
          throw classified;
        }

        const expDelay = this.baseDelayMs * 2 ** (attempt - 1);
        const jitter = Math.round(Math.random() * Math.min(250, expDelay * 0.25));
        const waitMs = classified.retryAfterMs ?? expDelay + jitter;
        logger.warn(
          {
            modality,
            model: this.model,
            attempt,
            waitMs,
            code: classified.code,
            statusCode: classified.statusCode,
          },
          "Retrying transient Workers AI error",
        );
        await this.sleepFn(waitMs);
      } finally {
        clearTimeout(timer);
        externalSignal?.removeEventListener("abort", onExternalAbort);
      }
    }

    throw lastError ?? new WorkersAiError("Workers AI request failed", { code: "TRANSIENT_ERROR", retryable: false });
  }
}
