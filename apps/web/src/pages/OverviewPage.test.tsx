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
        if (url.includes("/reports")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                items: [
                  {
                    id: "11111111-1111-4111-8111-111111111111",
                    reportType: "FOUND",
                    title: "Silver Keychain Near Library",
                    description: "Found near the north library entrance.",
                    category: "KEYS",
                    itemBrand: null,
                    itemColor: "Silver",
                    locationDescription: "North Library",
                    incidentDate: "2026-12-20",
                    status: "OPEN",
                    images: [],
                    createdAt: "2026-12-20T10:00:00.000Z",
                    updatedAt: "2026-12-20T10:00:00.000Z",
                  },
                ],
                pagination: { page: 1, limit: 6, total: 1, totalPages: 1 },
              },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: {} }),
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders consumer discovery home with brand identity and recent items without internal diagnostics", async () => {
    window.history.pushState({}, "", "/");
    render(<App />);

    expect(screen.getAllByText("LostLoop").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Find what was lost. Return what was found.").length).toBeGreaterThan(
      0,
    );
    expect(screen.getByRole("button", { name: "Search Items" })).toBeInTheDocument();
    expect(await screen.findByText("Silver Keychain Near Library")).toBeInTheDocument();
    expect(screen.queryByText(/pgvector/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Backend & Infrastructure Connectivity/i)).not.toBeInTheDocument();
  });
});
