import { getEnv } from "../config/env.js";

export interface EmbeddingResult {
  provider: string;
  model: string;
  dimensions: number;
  vector: number[];
}

export interface TextEmbeddingInput {
  title: string;
  description: string;
  category: string;
  itemBrand: string | null;
  itemColor: string | null;
}

export interface AiClient {
  embedText(input: TextEmbeddingInput): Promise<EmbeddingResult>;
  embedImage(buffer: Buffer, mimeType: string): Promise<EmbeddingResult>;
}

export class HttpAiClient implements AiClient {
  private readonly baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = (baseUrl ?? getEnv().AI_SERVICE_URL).replace(/\/$/, "");
  }

  async embedText(input: TextEmbeddingInput): Promise<EmbeddingResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`${this.baseUrl}/embeddings/text`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          title: input.title,
          description: input.description,
          category: input.category,
          item_brand: input.itemBrand,
          item_color: input.itemColor,
        }),
      });
      if (!res.ok) {
        throw new Error(`AI text embedding failed with status ${res.status}`);
      }
      return (await res.json()) as EmbeddingResult;
    } finally {
      clearTimeout(timeout);
    }
  }

  async embedImage(buffer: Buffer, mimeType: string): Promise<EmbeddingResult> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const formData = new FormData();
      const ext = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
      formData.append("file", new Blob([new Uint8Array(buffer)], { type: mimeType }), `report.${ext}`);

      const res = await fetch(`${this.baseUrl}/embeddings/image`, {
        method: "POST",
        signal: controller.signal,
        body: formData,
      });
      if (!res.ok) {
        throw new Error(`AI image embedding failed with status ${res.status}`);
      }
      return (await res.json()) as EmbeddingResult;
    } finally {
      clearTimeout(timeout);
    }
  }
}

let aiClient: AiClient | null = null;

export function getAiClient(): AiClient {
  if (!aiClient) {
    aiClient = new HttpAiClient();
  }
  return aiClient;
}

export function setAiClient(custom: AiClient | null): void {
  aiClient = custom;
}
