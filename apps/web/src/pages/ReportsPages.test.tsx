import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProtectedRoute } from "../components/auth/ProtectedRoute.js";
import { AppShell } from "../components/layout/AppShell.js";
import { AuthProvider } from "../context/AuthContext.js";
import { CreateReportPage } from "./CreateReportPage.js";
import { MyReportsPage } from "./MyReportsPage.js";
import { ReportDetailPage } from "./ReportDetailPage.js";
import { ReportsExplorerPage } from "./ReportsExplorerPage.js";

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

const sampleReport = {
  id: "11111111-1111-4111-8111-111111111111",
  reportType: "LOST" as const,
  title: "Silver MacBook Pro",
  description: "Left in Main Library 2nd floor study room",
  category: "ELECTRONICS" as const,
  itemBrand: "Apple",
  itemColor: "Silver",
  locationDescription: "Main Library",
  incidentDate: "2026-12-15",
  status: "OPEN" as const,
  images: [],
  isOwner: true,
  itemIdentifiers: "Serial-XYZ",
  createdAt: "2026-12-16T10:00:00.000Z",
  updatedAt: "2026-12-16T10:00:00.000Z",
};

function renderReportsApp(initialPath: string, fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AuthProvider>
        <AppShell>
          <Routes>
            <Route path="/reports" element={<ReportsExplorerPage />} />
            <Route
              path="/reports/new"
              element={
                <ProtectedRoute>
                  <CreateReportPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/reports/mine"
              element={
                <ProtectedRoute>
                  <MyReportsPage />
                </ProtectedRoute>
              }
            />
            <Route path="/reports/:id" element={<ReportDetailPage />} />
            <Route path="/login" element={<div>Login Screen</div>} />
          </Routes>
        </AppShell>
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe("Frontend Reporting Pages", () => {
  afterEach(() => {
    document.cookie = "lostloop_has_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders Reports Explorer, handles empty state, and filters reports", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/refresh")) {
        return Promise.resolve({
          ok: false,
          status: 401,
          json: async () => ({ success: false, error: { code: "UNAUTHORIZED", message: "No session" } }),
        });
      }
      if (url.includes("q=Missing")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { items: [], pagination: { page: 1, limit: 9, total: 0, totalPages: 1 } },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            items: [sampleReport],
            pagination: { page: 1, limit: 9, total: 1, totalPages: 1 },
          },
        }),
      });
    });

    renderReportsApp("/reports", fetchMock);

    expect(await screen.findByText("Silver MacBook Pro")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Missing" } });
    expect(await screen.findByText("No matching reports found")).toBeInTheDocument();
  });

  it("validates Create Report form, previews/removes images, and submits report", async () => {
    document.cookie = "lostloop_has_session=1; path=/";
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(() => "blob:preview-1"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });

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
      if (url.endsWith("/reports") && init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({ success: true, data: sampleReport }),
        });
      }
      if (url.includes(`/reports/${sampleReport.id}/matches`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [] }),
        });
      }
      if (url.includes(`/reports/${sampleReport.id}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleReport }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    renderReportsApp("/reports/new", fetchMock);

    expect(await screen.findByText("Submit a Lost or Found Report")).toBeInTheDocument();

    // Validation error when empty
    fireEvent.click(screen.getByRole("button", { name: "Submit Report" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Title must be at least 3/i);

    // Image preview & removal
    const file = new File(["img"], "photo.png", { type: "image/png" });
    const fileInput = screen.getByLabelText(/Item Photographs/i);
    fireEvent.change(fileInput, { target: { files: [file] } });
    expect(await screen.findByAltText("Preview 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.queryByAltText("Preview 1")).not.toBeInTheDocument();

    // Valid submission navigates to detail page
    fireEvent.change(screen.getByLabelText("Item Title"), { target: { value: "Silver MacBook Pro" } });
    fireEvent.change(screen.getByLabelText("Public Description"), {
      target: { value: "Left in Main Library 2nd floor study room" },
    });
    fireEvent.change(screen.getByLabelText("Approximate Location"), {
      target: { value: "Main Library" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit Report" }));

    await waitFor(() => {
      expect(screen.getByText("Silver MacBook Pro")).toBeInTheDocument();
    });
  });

  it("renders Report Detail with owner actions and My Reports management", async () => {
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
      if (url.includes("/reports/mine")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [sampleReport] }),
        });
      }
      if (url.includes(`/reports/${sampleReport.id}/matches`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [] }),
        });
      }
      if (url.includes(`/reports/${sampleReport.id}`)) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: sampleReport }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    renderReportsApp(`/reports/${sampleReport.id}`, fetchMock);

    expect(await screen.findByText("Silver MacBook Pro")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Report" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close Report" })).toBeInTheDocument();
    expect(screen.getByText("Serial-XYZ")).toBeInTheDocument();

    renderReportsApp("/reports/mine", fetchMock);
    expect(await screen.findByText("My Reports")).toBeInTheDocument();
    expect(await screen.findByText("Close")).toBeInTheDocument();
  });
});
