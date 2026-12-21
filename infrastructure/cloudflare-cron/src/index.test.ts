import { describe, expect, it, vi } from "vitest";
import worker, { triggerApiDrain, type CronEnv } from "./index.js";

describe("LostLoop Cloudflare Cron Worker", () => {
  const validEnv: CronEnv = {
    API_BASE_URL: "https://lostloop-api.onrender.com/",
    INTERNAL_CRON_SECRET: "super-secret-cron-token-123",
    DRAIN_TIMEOUT_MS: "5000",
  };

  it("constructs authenticated POST /api/v1/internal/cron/drain request", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://lostloop-api.onrender.com/api/v1/internal/cron/drain");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer super-secret-cron-token-123");
      expect(headers["X-Cron-Schedule"]).toBe("*/10 * * * *");
      return new Response(
        JSON.stringify({
          success: true,
          data: { matchingDrained: 2, detectionDrained: 1, notificationsDrained: 3 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const result = await triggerApiDrain(
      { cron: "*/10 * * * *", scheduledTime: 1797868800000 },
      validEnv,
      fetchFn,
    );
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("throws when API_BASE_URL or INTERNAL_CRON_SECRET is missing", async () => {
    await expect(
      triggerApiDrain(
        { cron: "*/10 * * * *", scheduledTime: Date.now() },
        { API_BASE_URL: "", INTERNAL_CRON_SECRET: "abc" },
      ),
    ).rejects.toThrow(/API_BASE_URL/i);

    await expect(
      triggerApiDrain(
        { cron: "*/10 * * * *", scheduledTime: Date.now() },
        { API_BASE_URL: "https://example.com", INTERNAL_CRON_SECRET: "" },
      ),
    ).rejects.toThrow(/INTERNAL_CRON_SECRET/i);
  });

  it("propagates non-2xx API failures without exposing secret", async () => {
    const fetchFn = vi.fn(async () => new Response("Internal Error", { status: 503 }));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      triggerApiDrain({ cron: "*/10 * * * *", scheduledTime: Date.now() }, validEnv, fetchFn),
    ).rejects.toThrow(/HTTP 503/);

    const logged = errSpy.mock.calls.flat().join(" ");
    expect(logged).not.toContain(validEnv.INTERNAL_CRON_SECRET);
    errSpy.mockRestore();
  });

  it("registers scheduled handler via ctx.waitUntil", async () => {
    const waitUntil = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    );
    await worker.scheduled(
      { cron: "*/10 * * * *", scheduledTime: Date.now() },
      validEnv,
      { waitUntil },
    );
    expect(waitUntil).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
