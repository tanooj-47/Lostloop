import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StaffRoute } from "../components/auth/ProtectedRoute.js";
import { AuthProvider } from "../context/AuthContext.js";
import { AdminConsolePage } from "./AdminConsolePage.js";

function makeUser(role: "USER" | "MODERATOR" | "ADMIN") {
  return {
    id: `u-${role.toLowerCase()}`,
    email: `${role.toLowerCase()}@example.com`,
    fullName: `${role} Account`,
    avatarUrl: null,
    role,
    emailVerified: true,
    emailVerifiedAt: "2026-12-10T00:00:00.000Z",
    isActive: true,
    lastLoginAt: "2026-12-10T00:00:00.000Z",
    createdAt: "2026-12-10T00:00:00.000Z",
  };
}

const sampleAnalytics = {
  dateRange: { from: null, to: null },
  users: { totalRegistered: 42, activeLast7d: 12, activeLast30d: 25, suspendedCount: 1 },
  reports: {
    totalLost: 15,
    totalFound: 19,
    openCount: 20,
    pendingReturnCount: 4,
    closedCount: 10,
    moderatedHiddenOrRemovedCount: 2,
    flaggedCount: 3,
  },
  claims: {
    totalSubmitted: 18,
    pendingCount: 5,
    approvedCount: 8,
    rejectedCount: 4,
    withdrawnCount: 1,
  },
  reunifications: { resolvedHandoversCount: 7, disputedHandoversCount: 1 },
  moderation: {
    openCasesCount: 3,
    inReviewCasesCount: 1,
    resolvedCasesCount: 6,
    avgResolutionHours: 4.5,
  },
  alerts: {
    openAlertsCount: 2,
    bySeverity: { LOW: 1, MEDIUM: 1, HIGH: 0, CRITICAL: 0 },
  },
  distributions: {
    byCategory: [{ category: "ELECTRONICS", count: 14 }],
    byStatus: [{ status: "OPEN", count: 20 }],
    dailyReportTrends: [{ date: "2026-12-19", lost: 2, found: 3 }],
  },
  conversion: { reportsWithMatchesCount: 12, matchesWithClaimsCount: 6 },
};

const sampleReport = {
  id: "r-100",
  userId: "u-owner",
  ownerEmail: "owner@example.com",
  ownerName: "Owner Name",
  reportType: "FOUND" as const,
  title: "Flagged Campus Backpack",
  description: "Found near library.",
  category: "WALLET_BAG" as const,
  status: "OPEN" as const,
  moderationStatus: "APPROVED" as const,
  moderationReason: null,
  moderatedAt: null,
  locationDescription: "Library",
  incidentDate: "2026-12-15",
  imageCount: 0,
  openFlagsCount: 1,
  createdAt: "2026-12-15T10:00:00.000Z",
  deletedAt: null,
};

const sampleTargetUser = {
  id: "u-target",
  email: "target@example.com",
  fullName: "Target User",
  role: "USER" as const,
  isActive: true,
  emailVerifiedAt: "2026-12-01T00:00:00.000Z",
  suspendedUntil: null,
  suspensionReason: null,
  policyViolationCount: 2,
  reportCount: 4,
  claimCount: 1,
  openAlertsCount: 1,
  lastLoginAt: "2026-12-15T00:00:00.000Z",
  createdAt: "2026-12-01T00:00:00.000Z",
};

describe("Phase 9 AdminConsolePage & StaffRoute", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = "lostloop_has_session=; Max-Age=0; path=/";
  });

  it("blocks non-staff USER via StaffRoute", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/auth/refresh")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { accessToken: "jwt-user", expiresInSeconds: 900, user: makeUser("USER") },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { csrfToken: "csrf" } }),
        });
      }),
    );

    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <AuthProvider>
          <Routes>
            <Route
              path="/admin"
              element={
                <StaffRoute>
                  <AdminConsolePage />
                </StaffRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText(/Access Denied/i)).toBeInTheDocument();
  });

  it("renders analytics overview KPIs for ADMIN", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/auth/refresh")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { accessToken: "jwt-admin", expiresInSeconds: 900, user: makeUser("ADMIN") },
            }),
          });
        }
        if (url.includes("/admin/analytics")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: sampleAnalytics }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { csrfToken: "csrf" } }),
        });
      }),
    );

    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin" element={<AdminConsolePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("42")).toBeInTheDocument();
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText(/Claims & Reunifications/i)).toBeInTheDocument();
  });

  it("submits report moderation action with mandatory reason", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/refresh")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { accessToken: "jwt-mod", expiresInSeconds: 900, user: makeUser("MODERATOR") },
          }),
        });
      }
      if (url.includes("/admin/reports?") || url.endsWith("/admin/reports")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { items: [sampleReport], total: 1, page: 1, limit: 20 },
          }),
        });
      }
      if (url.includes("/admin/reports/r-100/moderation")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { ...sampleReport, moderationStatus: "HIDDEN" },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf" } }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter initialEntries={["/admin/reports"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/:tab" element={<AdminConsolePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Flagged Campus Backpack")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Hide$/i }));
    const reasonInput = await screen.findByLabelText(/Reason \/ Investigation Notes/i);
    fireEvent.change(reasonInput, { target: { value: "Confirmed misleading listing" } });
    fireEvent.click(screen.getByRole("button", { name: /Confirm/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/admin/reports/r-100/moderation"),
        expect.objectContaining({ method: "PATCH" }),
      );
    });
  });

  it("enforces ADMIN-only Suspend control vs MODERATOR read-only view on Users tab", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/auth/refresh")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { accessToken: "jwt-mod", expiresInSeconds: 900, user: makeUser("MODERATOR") },
            }),
          });
        }
        if (url.includes("/admin/users")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { items: [sampleTargetUser], total: 1, page: 1, limit: 20 },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { csrfToken: "csrf" } }),
        });
      }),
    );

    render(
      <MemoryRouter initialEntries={["/admin/users"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/:tab" element={<AdminConsolePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("Target User")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Suspend$/i })).not.toBeInTheDocument();
  });

  it("renders Moderation Queue, Suspicious Alerts with worker status, and Audit History tabs", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/auth/refresh")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { accessToken: "jwt-admin", expiresInSeconds: 900, user: makeUser("ADMIN") },
            }),
          });
        }
        if (url.includes("/admin/moderation-queue")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                items: [
                  {
                    id: "mc-1",
                    sourceType: "USER_FLAG",
                    status: "OPEN",
                    priority: "HIGH",
                    targetReportId: "r-100",
                    targetReportTitle: "Flagged Watch",
                    targetUserId: "u-owner",
                    targetUserEmail: "owner@example.com",
                    reportedByUserId: "u-rep",
                    reason: "Suspicious listing",
                    details: {},
                    assignedToUserId: null,
                    resolutionNotes: null,
                    resolvedByUserId: null,
                    resolvedAt: null,
                    createdAt: "2026-12-19T10:00:00.000Z",
                    updatedAt: "2026-12-19T10:00:00.000Z",
                  },
                ],
                pagination: { page: 1, limit: 15, total: 1, totalPages: 1 },
              },
            }),
          });
        }
        if (url.includes("/admin/suspicious-activity/status")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                workerRunning: true,
                pendingJobs: 0,
                processingJobs: 0,
                completedJobs: 12,
                failedJobs: 0,
                totalRetries: 1,
                lastSuccessAt: "2026-12-20T12:00:00.000Z",
                lastFailureAt: null,
                lastScheduledRunAt: "2026-12-20T12:00:00.000Z",
                avgProcessingMs: 14,
              },
            }),
          });
        }
        if (url.includes("/admin/suspicious-activity")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { items: [], pagination: { page: 1, limit: 15, total: 0, totalPages: 1 } },
            }),
          });
        }
        if (url.includes("/admin/audit-logs")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                items: [
                  {
                    id: "log-1",
                    actorUserId: "u-admin",
                    actorEmail: "admin@example.com",
                    actorRole: "ADMIN",
                    action: "REPORT_HIDE",
                    targetType: "REPORT",
                    targetId: "r-100",
                    reason: "Hidden after user flag",
                    metadata: {},
                    createdAt: "2026-12-20T11:00:00.000Z",
                  },
                ],
                pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
              },
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { csrfToken: "csrf" } }),
        });
      }),
    );

    const { unmount } = render(
      <MemoryRouter initialEntries={["/admin/queue"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/:tab" element={<AdminConsolePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Suspicious listing")).toBeInTheDocument();
    unmount();

    const alertsRender = render(
      <MemoryRouter initialEntries={["/admin/alerts"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/:tab" element={<AdminConsolePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Completed: 12/i)).toBeInTheDocument();
    expect(screen.getByText(/No suspicious activity alerts match this filter/i)).toBeInTheDocument();
    alertsRender.unmount();

    render(
      <MemoryRouter initialEntries={["/admin/audit"]}>
        <AuthProvider>
          <Routes>
            <Route path="/admin/:tab" element={<AdminConsolePage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Hidden after user flag/i)).toBeInTheDocument();
  });
});
