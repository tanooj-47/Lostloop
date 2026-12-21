import { describe, expect, it, vi } from "vitest";
import { WorkersAiClient, WorkersAiError } from "./workers-ai-client.js";

function make512Vec(fill = 1, scale = 1): number[] {
  return Array.from({ length: 512 }, (_, i) => (i === 0 ? fill * scale : 0.01 * scale));
}

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("WorkersAiClient", () => {
  const baseOpts = {
    accountId: "acc-test-123",
    apiToken: "tok-secret-never-logged",
    sleepFn: async () => {},
  };

  it("generates and L2-normalizes a valid 512d text embedding using the input parameter", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body));
      expect(parsed.dimensions).toBe(512);
      expect(Array.isArray(parsed.input)).toBe(true);
      expect(parsed.input[0]).toContain("Black leather wallet");
      expect(parsed.input[0]).not.toContain("Lost item");
      return jsonResponse({ success: true, result: { data: [{ embedding: make512Vec(3, 2) }] } });
    });

    const client = new WorkersAiClient({ ...baseOpts, fetchFn });
    const res = await client.embedText({
      title: "Lost item Black leather wallet",
      description: "Dropped near library",
      category: "WALLET_BAG",
      itemBrand: "Fossil",
      itemColor: "Black",
    });

    expect(res.provider).toBe("cloudflare_workers_ai");
    expect(res.model).toBe("@cf/google/embeddinggemma-2");
    expect(res.modelVersion).toBe("embeddinggemma-2@v1-512d");
    expect(res.dimensions).toBe(512);
    expect(res.vector).toHaveLength(512);
    const norm = Math.sqrt(res.vector.reduce((a, b) => a + b * b, 0));
    expect(norm).toBeCloseTo(1.0, 5);
  });

  it("generates a valid 512d image embedding using messages + base64 data URI", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body));
      expect(parsed.dimensions).toBe(512);
      const item = parsed.messages[0][0].content[0];
      expect(item.type).toBe("image_url");
      expect(item.image_url.url).toMatch(/^data:image\/png;base64,/);
      return jsonResponse({ success: true, result: { data: [{ embedding: make512Vec(2, 1) }] } });
    });

    const client = new WorkersAiClient({ ...baseOpts, fetchFn });
    const res = await client.embedImage(Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
    expect(res.dimensions).toBe(512);
    expect(res.vector).toHaveLength(512);
  });

  it("rejects empty, unsupported MIME, and oversized images without calling API", async () => {
    const fetchFn = vi.fn();
    const client = new WorkersAiClient({ ...baseOpts, maxImageSizeBytes: 10, fetchFn });

    await expect(client.embedImage(Buffer.alloc(0), "image/png")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(client.embedImage(Buffer.from("abc"), "image/gif")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(client.embedImage(Buffer.alloc(20), "image/jpeg")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("rejects invalid JSON, success=false, wrong dimensions, NaN/Infinity, and zero-norm vectors", async () => {
    const badResponses = [
      () => new Response("not-json", { status: 200 }),
      () => jsonResponse({ success: false, errors: [{ message: "bad" }] }),
      () => jsonResponse({ success: true, result: { data: [{ embedding: [0.1, 0.2] }] } }),
      () => {
        const v = make512Vec();
        v[10] = Number.NaN;
        return jsonResponse({ success: true, result: { data: [{ embedding: v }] } });
      },
      () => jsonResponse({ success: true, result: { data: [{ embedding: new Array(512).fill(0) }] } }),
    ];

    for (const makeResp of badResponses) {
      const fetchFn = vi.fn(async () => makeResp());
      const client = new WorkersAiClient({ ...baseOpts, fetchFn });
      await expect(
        client.embedText({
          title: "Wallet",
          description: "Black",
          category: "WALLET_BAG",
          itemBrand: null,
          itemColor: null,
        }),
      ).rejects.toBeInstanceOf(WorkersAiError);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });

  it("does not retry 401/403 authentication failures", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: "unauthorized" }, 401));
    const client = new WorkersAiClient({ ...baseOpts, fetchFn });

    await expect(
      client.embedText({
        title: "Keys",
        description: "Silver",
        category: "KEYS",
        itemBrand: null,
        itemColor: null,
      }),
    ).rejects.toMatchObject({ code: "AUTH_ERROR", statusCode: 401, retryable: false });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("retries 429 rate limits and succeeds when subsequent attempt passes", async () => {
    let calls = 0;
    const fetchFn = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ error: "rate limit" }, 429, { "retry-after": "0" });
      }
      return jsonResponse({ success: true, result: { data: [{ embedding: make512Vec() }] } });
    });

    const client = new WorkersAiClient({ ...baseOpts, maxRetries: 3, fetchFn });
    const res = await client.embedText({
      title: "Phone",
      description: "Blue",
      category: "ELECTRONICS",
      itemBrand: null,
      itemColor: null,
    });
    expect(calls).toBe(2);
    expect(res.dimensions).toBe(512);
  });

  it("handles timeouts and exhausts bounded retries on transient 5xx/network errors", async () => {
    const timeoutFetch = vi.fn(async () => {
      const err = new Error("aborted");
      err.name = "AbortError";
      throw err;
    });
    const timeoutClient = new WorkersAiClient({
      ...baseOpts,
      maxRetries: 2,
      fetchFn: timeoutFetch,
    });
    await expect(
      timeoutClient.embedText({
        title: "Bag",
        description: "Green",
        category: "WALLET_BAG",
        itemBrand: null,
        itemColor: null,
      }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(timeoutFetch).toHaveBeenCalledTimes(2);

    const err503Fetch = vi.fn(async () => jsonResponse({ error: "unavailable" }, 503));
    const errClient = new WorkersAiClient({ ...baseOpts, maxRetries: 3, fetchFn: err503Fetch });
    await expect(
      errClient.embedText({
        title: "Bag",
        description: "Green",
        category: "WALLET_BAG",
        itemBrand: null,
        itemColor: null,
      }),
    ).rejects.toMatchObject({ code: "TRANSIENT_ERROR", statusCode: 503 });
    expect(err503Fetch).toHaveBeenCalledTimes(3);
  });
});
