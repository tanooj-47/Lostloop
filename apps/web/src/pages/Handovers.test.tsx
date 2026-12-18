import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../context/AuthContext.js";
import { HandoverDetailPage } from "./HandoverDetailPage.js";
import { HandoversPage } from "./HandoversPage.js";

const mockUser = {
  id: "u-finder",
  email: "finder@example.com",
  fullName: "Alex Finder",
  avatarUrl: null,
  role: "USER" as const,
  emailVerified: true,
  emailVerifiedAt: "2026-12-10T00:00:00.000Z",
  isActive: true,
  lastLoginAt: "2026-12-10T00:00:00.000Z",
  createdAt: "2026-12-10T00:00:00.000Z",
};

const sampleHandover = {
  id: "h1",
  claimId: "c1",
  reportId: "r1",
  reportTitle: "Black Leather Wallet",
  reportCategory: "WALLET_BAG" as const,
  reportStatus: "PENDING_RETURN" as const,
  reportLocationDescription: "Central Library",
  reportIncidentDate: "2026-12-10",
  reportImageUrl: null,
  finderUserId: "u-finder",
  finderName: "Alex Finder",
  claimantUserId: "u-claimant",
  claimantName: "Sam Claimant",
  viewerRole: "FINDER" as const,
  status: "PENDING_HANDOVER" as const,
  finderConfirmedAt: null,
  claimantConfirmedAt: null,
  proposedHandoverAt: null,
  handoverNotes: null,
  disputeReason: null,
  disputedByUserId: null,
  disputedAt: null,
  resolvedByUserId: null,
  resolutionOutcome: null,
  resolvedAt: null,
  createdAt: "2026-12-10T00:00:00.000Z",
  updatedAt: "2026-12-10T00:00:00.000Z",
};

describe("Frontend Handover Center & Detail Pages", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = "lostloop_has_session=; Max-Age=0; path=/";
  });

  it("renders HandoversPage with role badge, filters, and empty state", async () => {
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
      if (url.includes("/handovers/mine")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [sampleHandover] }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/handovers"]}>
        <AuthProvider>
          <Routes>
            <Route path="/handovers" element={<HandoversPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Item Handover Center")).toBeInTheDocument();
    expect(await screen.findByText("Black Leather Wallet")).toBeInTheDocument();
    expect(screen.getByText("Your Role: FINDER")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Completed" }));
    expect(await screen.findByText("No handovers match the selected filter.")).toBeInTheDocument();
  });

  it("renders HandoverDetailPage and confirms finder handover", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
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
      if (url.includes("/handovers/h1/confirm") && init?.method === "PATCH") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              ...sampleHandover,
              status: "CONFIRMED",
              finderConfirmedAt: "2026-12-10T12:00:00.000Z",
            },
          }),
        });
      }
      if (url.includes("/handovers/h1")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleHandover }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/handovers/h1"]}>
        <AuthProvider>
          <Routes>
            <Route path="/handovers/:id" element={<HandoverDetailPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Black Leather Wallet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm Item Handed Over" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, Confirm" }));

    expect(
      await screen.findByText(/Your confirmation was recorded. Waiting for the other party/i),
    ).toBeInTheDocument();
  });
});
