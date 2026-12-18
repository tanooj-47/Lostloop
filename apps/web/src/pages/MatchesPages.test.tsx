import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProtectedRoute } from "../components/auth/ProtectedRoute.js";
import { AppShell } from "../components/layout/AppShell.js";
import { AuthProvider } from "../context/AuthContext.js";
import { MatchDetailPage } from "./MatchDetailPage.js";
import { MatchesPage } from "./MatchesPage.js";

const mockUser = {
  id: "u1",
  email: "alex@example.com",
  fullName: "Alex Rivera",
  avatarUrl: null,
  role: "USER" as const,
  emailVerified: true,
  emailVerifiedAt: "2026-12-18T00:00:00.000Z",
  isActive: true,
  lastLoginAt: "2026-12-18T00:00:00.000Z",
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
};

const sampleMatch = {
  id: "55555555-5555-4555-8555-555555555555",
  lostReport: {
    id: "11111111-1111-4111-8111-111111111111",
    reportType: "LOST" as const,
    title: "Black Leather Wallet",
    description: "Lost black leather wallet with small silver logo",
    category: "WALLET_BAG" as const,
    itemBrand: null,
    itemColor: "Black",
    locationDescription: "Main Library",
    incidentDate: "2026-12-16",
    status: "OPEN" as const,
    images: [],
    isOwner: true,
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
  },
  foundReport: {
    id: "22222222-2222-4222-8222-222222222222",
    reportType: "FOUND" as const,
    title: "Found Black Leather Wallet",
    description: "Black leather wallet found near library",
    category: "WALLET_BAG" as const,
    itemBrand: null,
    itemColor: "Black",
    locationDescription: "Library Entrance",
    incidentDate: "2026-12-16",
    status: "OPEN" as const,
    images: [],
    isOwner: false,
    createdAt: "2026-12-16T11:00:00.000Z",
    updatedAt: "2026-12-16T11:00:00.000Z",
  },
  perspective: "LOST_OWNER" as const,
  scores: {
    textScore: 0.91,
    imageScore: null,
    categoryScore: 1,
    attributeScore: 1,
    geoScore: null,
    temporalScore: 1,
  },
  relevanceScore: 0.93,
  algorithmVersion: "hybrid-v1",
  explanations: [
    {
      signal: "text" as const,
      reason: "Item titles and descriptions share strong semantic similarity.",
      contribution: 0.55,
    },
  ],
  missingSignals: ["image_comparison", "location_coordinates"],
  status: "SUGGESTED" as const,
  createdAt: "2026-12-16T11:05:00.000Z",
  updatedAt: "2026-12-16T11:05:00.000Z",
};

function renderMatchesApp(initialPath: string, fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AuthProvider>
        <AppShell>
          <Routes>
            <Route
              path="/matches"
              element={
                <ProtectedRoute>
                  <MatchesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/matches/:id"
              element={
                <ProtectedRoute>
                  <MatchDetailPage />
                </ProtectedRoute>
              }
            />
          </Routes>
        </AppShell>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe("Frontend AI Matching Pages", () => {
  afterEach(() => {
    document.cookie = "lostloop_has_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders Matches list, handles Dismiss, and renders Match Detail comparison", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/refresh")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { accessToken: "jwt-123", expiresInSeconds: 900, user: mockUser },
          }),
        });
      }
      if (url.includes("/dismiss")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { ...sampleMatch, status: "DISMISSED" },
          }),
        });
      }
      if (url.includes("/viewed")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { ...sampleMatch, status: "VIEWED" },
          }),
        });
      }
      if (url.includes(`/matches/${sampleMatch.id}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleMatch }),
        });
      }
      if (url.includes("/matches")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: [sampleMatch],
              pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
            },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    renderMatchesApp("/matches", fetchMock);
    expect(await screen.findByText("AI Match Suggestions")).toBeInTheDocument();
    expect(await screen.findByText("93% Match Score")).toBeInTheDocument();
    expect(screen.getByText("Found Black Leather Wallet")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    renderMatchesApp(`/matches/${sampleMatch.id}`, fetchMock);
    expect(await screen.findByText("Side-by-Side Match Comparison")).toBeInTheDocument();
    expect(screen.getByText("93% Match Relevance Score")).toBeInTheDocument();
    expect(screen.getByText("Claim This Found Item")).toBeInTheDocument();
  });
});
