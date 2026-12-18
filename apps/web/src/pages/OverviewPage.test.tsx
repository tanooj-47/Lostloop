import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";

describe("LostLoop App Shell", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((input: string | URL) => {
        const url = String(input);
        if (url.includes("/auth/refresh")) {
          return Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({
              success: false,
              error: { code: "MISSING_REFRESH_TOKEN", message: "Refresh token missing" },
            }),
          });
        }
        if (url.includes("/auth/csrf")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { csrfToken: "test-csrf" },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: "ok",
              service: "lostloop-api",
              version: "0.1.0",
              environment: "test",
              timestamp: new Date().toISOString(),
              uptimeSeconds: 1,
              checks: {
                database: {
                  status: "up",
                  latencyMs: 1.2,
                  extensions: {
                    vector: true,
                    postgis: true,
                  },
                },
                redis: {
                  status: "up",
                  latencyMs: 0.8,
                },
              },
            },
          }),
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders brand identity, tagline, and health status card", async () => {
    window.history.pushState({}, "", "/");
    render(<App />);

    expect(screen.getAllByText("LostLoop").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Find what was lost. Return what was found.").length).toBeGreaterThan(
      0,
    );
    expect(await screen.findByText("Healthy")).toBeInTheDocument();
    expect(screen.getAllByText("Enabled")).toHaveLength(2);
  });
});
