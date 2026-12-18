import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Navbar } from "../components/layout/Navbar.js";
import { AuthProvider } from "../context/AuthContext.js";
import { ProfilePage } from "./ProfilePage.js";

const mockUser = {
  id: "u1",
  email: "user@example.com",
  fullName: "Alex Rivera",
  avatarUrl: null,
  role: "USER" as const,
  emailVerified: true,
  emailVerifiedAt: "2026-12-10T00:00:00.000Z",
  isActive: true,
  lastLoginAt: "2026-12-10T00:00:00.000Z",
  createdAt: "2026-12-10T00:00:00.000Z",
};

const sampleNotifications = [
  {
    id: "n1",
    type: "NEW_POTENTIAL_MATCH",
    title: "New Potential AI Match",
    message: "A 94% match was found for your lost wallet.",
    relatedReportId: "r1",
    relatedClaimId: null,
    relatedMatchId: "m1",
    readAt: null,
    createdAt: new Date().toISOString(),
  },
  {
    id: "n2",
    type: "CLAIM_APPROVED",
    title: "Ownership Claim Approved",
    message: "Your ownership claim was approved.",
    relatedReportId: "r2",
    relatedClaimId: "c1",
    relatedMatchId: null,
    readAt: null,
    createdAt: new Date().toISOString(),
  },
];

describe("Frontend Notification Bell & Preferences", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.cookie = "lostloop_has_session=; Max-Age=0; path=/";
  });

  it("renders unread badge, opens notification center, marks read and marks all read", async () => {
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
      if (url.includes("/notifications/unread-count")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { unreadCount: 2 } }),
        });
      }
      if (url.includes("/notifications/read-all") && init?.method === "PATCH") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { updatedCount: 1 } }),
        });
      }
      if (url.includes("/notifications/n1/read") && init?.method === "PATCH") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { ...sampleNotifications[0], readAt: new Date().toISOString() },
          }),
        });
      }
      if (url.includes("/notifications?")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: sampleNotifications,
              unreadCount: 2,
              pagination: { page: 1, limit: 10, total: 2, totalPages: 1 },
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
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <AuthProvider>
          <Navbar />
        </AuthProvider>
      </MemoryRouter>,
    );

    const badge = await screen.findByTestId("notif-unread-badge");
    expect(badge).toHaveTextContent("2");

    fireEvent.click(screen.getByRole("button", { name: /Notifications \(2 unread\)/i }));
    expect(await screen.findByText("New Potential AI Match")).toBeInTheDocument();
    expect(screen.getByText("Ownership Claim Approved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: 'Mark "New Potential AI Match" as read' }));
    await waitFor(() => {
      expect(screen.getByTestId("notif-unread-badge")).toHaveTextContent("1");
    });

    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    await waitFor(() => {
      expect(screen.queryByTestId("notif-unread-badge")).not.toBeInTheDocument();
    });
  });

  it("loads and saves notification preferences on ProfilePage", async () => {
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
      if (url.includes("/notifications/preferences") && init?.method === "PATCH") {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              inAppEnabled: true,
              emailEnabled: true,
              matchEmailEnabled: false,
              claimEmailEnabled: true,
              updatedAt: new Date().toISOString(),
            },
          }),
        });
      }
      if (url.includes("/notifications/preferences")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              inAppEnabled: true,
              emailEnabled: true,
              matchEmailEnabled: true,
              claimEmailEnabled: true,
              updatedAt: new Date().toISOString(),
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
    vi.stubGlobal("fetch", fetchMock);

    render(
      <MemoryRouter>
        <AuthProvider>
          <ProfilePage />
        </AuthProvider>
      </MemoryRouter>,
    );

    const matchEmailCheckbox = await screen.findByRole("checkbox", {
      name: /Potential AI Match Emails/i,
    });
    expect(matchEmailCheckbox).toBeChecked();

    fireEvent.click(matchEmailCheckbox);
    expect(matchEmailCheckbox).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Save Notification Preferences" }));
    expect(await screen.findByText("Notification preferences saved.")).toBeInTheDocument();
  });
});
