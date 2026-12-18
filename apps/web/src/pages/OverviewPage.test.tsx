import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";

describe("LostLoop App Shell", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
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
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders brand identity, tagline, and health status card", async () => {
    render(<App />);

    expect(screen.getAllByText("LostLoop").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Find what was lost. Return what was found.").length).toBeGreaterThan(
      0,
    );
    expect(await screen.findByText("Healthy")).toBeInTheDocument();
    expect(screen.getAllByText("Enabled")).toHaveLength(2);
  });
});
