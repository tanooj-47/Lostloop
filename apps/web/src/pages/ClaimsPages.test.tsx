import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProtectedRoute } from "../components/auth/ProtectedRoute.js";
import { AppShell } from "../components/layout/AppShell.js";
import { AuthProvider } from "../context/AuthContext.js";
import { ClaimDetailPage } from "./ClaimDetailPage.js";
import { ClaimsReceivedPage } from "./ClaimsReceivedPage.js";
import { MyClaimsPage } from "./MyClaimsPage.js";
import { SubmitClaimPage } from "./SubmitClaimPage.js";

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

const foundReport = {
  id: "22222222-2222-4222-8222-222222222222",
  reportType: "FOUND" as const,
  title: "Black Leather Wallet",
  description: "Found near Student Union",
  category: "WALLET_BAG" as const,
  itemBrand: null,
  itemColor: "Black",
  locationDescription: "Student Union",
  incidentDate: "2026-12-16",
  status: "OPEN" as const,
  images: [],
  isOwner: false,
  createdAt: "2026-12-16T10:00:00.000Z",
  updatedAt: "2026-12-16T10:00:00.000Z",
};

const sampleClaim = {
  id: "33333333-3333-4333-8333-333333333333",
  reportId: foundReport.id,
  reportTitle: foundReport.title,
  reportStatus: "OPEN" as const,
  reportLocation: "Student Union",
  linkedLostReportId: null,
  linkedLostReportTitle: null,
  claimantName: "Jordan Lee",
  status: "PENDING" as const,
  reviewerNotes: null,
  submittedAt: "2026-12-17T10:00:00.000Z",
  reviewedAt: null,
  updatedAt: "2026-12-17T10:00:00.000Z",
  description: "Dropped near the coffee counter.",
  identifyingDetails: "Initials JL embossed inside.",
  attachments: [],
  isClaimant: false,
  canReview: true,
};

function renderClaimsApp(initialPath: string, fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AuthProvider>
        <AppShell>
          <Routes>
            <Route
              path="/reports/:id/claim"
              element={
                <ProtectedRoute>
                  <SubmitClaimPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/claims/mine"
              element={
                <ProtectedRoute>
                  <MyClaimsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/claims/received"
              element={
                <ProtectedRoute>
                  <ClaimsReceivedPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/claims/:id"
              element={
                <ProtectedRoute>
                  <ClaimDetailPage />
                </ProtectedRoute>
              }
            />
          </Routes>
        </AppShell>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe("Frontend Claims & Ownership Verification Pages", () => {
  afterEach(() => {
    document.cookie = "lostloop_has_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("validates and submits an ownership claim with optional linked LOST report", async () => {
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
      if (url.includes(`/reports/${foundReport.id}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: foundReport }),
        });
      }
      if (url.includes("/reports/mine")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                ...foundReport,
                id: "44444444-4444-4444-8444-444444444444",
                reportType: "LOST",
                title: "My Lost Wallet",
              },
            ],
          }),
        });
      }
      if (url.endsWith("/claims") && init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({ success: true, data: sampleClaim }),
        });
      }
      if (url.includes(`/claims/${sampleClaim.id}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleClaim }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    renderClaimsApp(`/reports/${foundReport.id}/claim`, fetchMock);

    expect(await screen.findByText(/Claim Ownership: Black Leather Wallet/i)).toBeInTheDocument();
    expect(screen.getByText(/My Lost Wallet/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Submit Ownership Claim" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/at least 10 characters/i);

    fireEvent.change(screen.getByLabelText("Ownership Explanation"), {
      target: { value: "Dropped near the coffee counter yesterday afternoon." },
    });
    fireEvent.change(screen.getByLabelText("Private Identifying Details"), {
      target: { value: "Initials JL embossed inside" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit Ownership Claim" }));

    await waitFor(() => {
      expect(screen.getByText(/Claim for: Black Leather Wallet/i)).toBeInTheDocument();
    });
  });

  it("renders My Claims and Claims Received with filters, and confirms decision on Claim Detail", async () => {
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
      if (url.includes("/claims/mine")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [sampleClaim] }),
        });
      }
      if (url.includes("/claims/received")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [sampleClaim] }),
        });
      }
      if (url.includes("/decision")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { ...sampleClaim, status: "APPROVED", canReview: false },
          }),
        });
      }
      if (url.includes(`/claims/${sampleClaim.id}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleClaim }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    renderClaimsApp("/claims/mine", fetchMock);
    expect(await screen.findByRole("heading", { name: "My Claims" })).toBeInTheDocument();
    expect(await screen.findByText("Black Leather Wallet")).toBeInTheDocument();

    cleanup();
    renderClaimsApp("/claims/received", fetchMock);
    expect(await screen.findByRole("heading", { name: "Claims Received" })).toBeInTheDocument();
    expect(await screen.findByText("Review Claim")).toBeInTheDocument();

    cleanup();
    renderClaimsApp(`/claims/${sampleClaim.id}`, fetchMock);
    expect(await screen.findByText("Review Ownership Decision")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve Claim" }));
    expect(await screen.findByText(/Confirm decision:/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm APPROVED" }));

    await waitFor(() => {
      expect(screen.queryByText(/Confirm decision:/i)).not.toBeInTheDocument();
      expect(screen.getByText("APPROVED")).toBeInTheDocument();
    });
  });
});
