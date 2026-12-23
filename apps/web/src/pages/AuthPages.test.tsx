import { StrictMode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ProtectedRoute } from "../components/auth/ProtectedRoute.js";
import { AppShell } from "../components/layout/AppShell.js";
import { AuthProvider } from "../context/AuthContext.js";
import { ForgotPasswordPage } from "./ForgotPasswordPage.js";
import { LoginPage } from "./LoginPage.js";
import { ProfilePage } from "./ProfilePage.js";
import { RegisterPage } from "./RegisterPage.js";
import { ResetPasswordPage } from "./ResetPasswordPage.js";
import { VerifyEmailPage } from "./VerifyEmailPage.js";

function renderWithAuth(initialPath: string, fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", fetchMock);
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AuthProvider>
        <AppShell>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route
              path="/profile"
              element={
                <ProtectedRoute>
                  <ProfilePage />
                </ProtectedRoute>
              }
            />
          </Routes>
        </AppShell>
      </AuthProvider>
    </MemoryRouter>,
  );
}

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

describe("Frontend Authentication & Profile Flows", () => {
  afterEach(() => {
    document.cookie = "lostloop_has_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("validates registration form before calling API", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: { code: "UNAUTHORIZED", message: "No session" } }),
    });

    renderWithAuth("/register", fetchMock);
    fireEvent.click(screen.getByRole("button", { name: "Create Account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/full name/i);
  });

  it("validates login form and redirects unauthenticated profile access to login", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ success: false, error: { code: "UNAUTHORIZED", message: "No session" } }),
    });

    renderWithAuth("/profile", fetchMock);

    expect(await screen.findByText("Sign in to LostLoop")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/valid email/i);
  });

  it("verifies email token from URL query string", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/verify-email")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { message: "Email address verified successfully. You can now sign in." },
          }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: { code: "UNAUTHORIZED", message: "No session" } }),
      });
    });

    renderWithAuth("/verify-email?token=valid_token_12345", fetchMock);

    expect(
      await screen.findByText("Email address verified successfully. You can now sign in."),
    ).toBeInTheDocument();
  });

  it("submits forgot password and reset password forms", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/forgot-password")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { message: "If an account exists for that email, a password reset link has been sent." },
          }),
        });
      }
      if (url.includes("/auth/reset-password")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { message: "Password reset successful. Please sign in with your new password." },
          }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: { code: "UNAUTHORIZED", message: "No session" } }),
      });
    });

    renderWithAuth("/forgot-password", fetchMock);
    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: "alex@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send Reset Link" }));
    expect(await screen.findByText(/password reset link/i)).toBeInTheDocument();

    renderWithAuth("/reset-password?token=reset_token_12345", fetchMock);
    fireEvent.change(screen.getByLabelText("New Password"), {
      target: { value: "NewPassword456!" },
    });
    fireEvent.change(screen.getByLabelText("Confirm New Password"), {
      target: { value: "NewPassword456!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset Password" }));
    expect(await screen.findByText(/Password reset successful/i)).toBeInTheDocument();
  });

  it("restores session, updates profile, and logs out", async () => {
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
      if (url.includes("/users/me")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { ...mockUser, fullName: "Alex Updated" },
          }),
        });
      }
      if (url.includes("/auth/logout")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { message: "Logged out successfully." } }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    renderWithAuth("/profile", fetchMock);

    expect(await screen.findByText("Profile Settings")).toBeInTheDocument();
    expect(screen.getByText("alex@example.com")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Alex Updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));

    expect(await screen.findByText("Profile updated successfully.")).toBeInTheDocument();

    const signOutButtons = screen.getAllByRole("button", { name: /^Sign Out$/i });
    fireEvent.click(signOutButtons[0]!);
    await waitFor(() => {
      expect(screen.getByText("Sign in to LostLoop")).toBeInTheDocument();
    });
  });

  it("deduplicates concurrent refreshSession calls under React StrictMode", async () => {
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
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { csrfToken: "csrf-123" } }),
      });
    });

    vi.stubGlobal("fetch", fetchMock);
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/profile"]}>
          <AuthProvider>
            <AppShell>
              <Routes>
                <Route
                  path="/profile"
                  element={
                    <ProtectedRoute>
                      <ProfilePage />
                    </ProtectedRoute>
                  }
                />
              </Routes>
            </AppShell>
          </AuthProvider>
        </MemoryRouter>
      </StrictMode>,
    );

    expect(await screen.findByText("Profile Settings")).toBeInTheDocument();
    const refreshCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/auth/refresh"));
    expect(refreshCalls).toHaveLength(1);
  });

  it("sends only one verify-email request per token under React StrictMode", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/verify-email")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { message: "Email address verified successfully. You can now sign in." },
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
      <StrictMode>
        <MemoryRouter initialEntries={["/verify-email?token=strictmode_token_12345"]}>
          <AuthProvider>
            <AppShell>
              <Routes>
                <Route path="/verify-email" element={<VerifyEmailPage />} />
              </Routes>
            </AppShell>
          </AuthProvider>
        </MemoryRouter>
      </StrictMode>,
    );

    expect(
      await screen.findByText("Email address verified successfully. You can now sign in."),
    ).toBeInTheDocument();
    const verifyCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/auth/verify-email"));
    expect(verifyCalls).toHaveLength(1);
  });

  it("displays Try a demo account panel when enabled, supports Use & Copy without auto-submit, and hides when disabled", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/auth/login")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { accessToken: "tok", user: { ...mockUser, role: "ADMIN" } },
          }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: { code: "UNAUTHORIZED", message: "No session" } }),
      });
    });

    // 1. Absent when disabled
    vi.stubEnv("VITE_DEMO_ACCOUNTS_ENABLED", "false");
    const firstRender = renderWithAuth("/login", fetchMock);
    expect(await screen.findByText("Sign in to LostLoop")).toBeInTheDocument();
    expect(screen.queryByText("Try a demo account")).not.toBeInTheDocument();
    firstRender.unmount();

    // 2. Visible when enabled with all three roles and descriptions
    vi.stubEnv("VITE_DEMO_ACCOUNTS_ENABLED", "true");
    vi.stubEnv("VITE_DEMO_USER_EMAIL", "aarav.user@demo.lostloop.local");
    vi.stubEnv("VITE_DEMO_MODERATOR_EMAIL", "meera.mod@demo.lostloop.local");
    vi.stubEnv("VITE_DEMO_ADMIN_EMAIL", "vikram.admin@demo.lostloop.local");
    vi.stubEnv("VITE_DEMO_PASSWORD", "DemoPass!2026");

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderWithAuth("/login", fetchMock);

    expect(await screen.findByText("Try a demo account")).toBeInTheDocument();
    expect(screen.getByText(/Explore reporting and matching/)).toBeInTheDocument();
    expect(screen.getByText(/Explore moderation features/)).toBeInTheDocument();
    expect(screen.getByText(/Explore administrative features/)).toBeInTheDocument();

    const emailInput = screen.getByLabelText("Email Address") as HTMLInputElement;
    const passwordInput = screen.getByLabelText("Password") as HTMLInputElement;

    // 3. USER Use fills email + password without submitting
    fireEvent.click(screen.getByRole("button", { name: "Use USER demo account" }));
    expect(emailInput.value).toBe("aarav.user@demo.lostloop.local");
    expect(passwordInput.value).toBe("DemoPass!2026");

    // 4. MODERATOR Use fills email + password without submitting
    fireEvent.click(screen.getByRole("button", { name: "Use MODERATOR demo account" }));
    expect(emailInput.value).toBe("meera.mod@demo.lostloop.local");
    expect(passwordInput.value).toBe("DemoPass!2026");

    // 5. ADMIN Use fills email + password without submitting
    fireEvent.click(screen.getByRole("button", { name: "Use ADMIN demo account" }));
    expect(emailInput.value).toBe("vikram.admin@demo.lostloop.local");
    expect(passwordInput.value).toBe("DemoPass!2026");

    // Must NOT auto-submit
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/auth/login"))).toHaveLength(0);

    // 6. Copy copies ONLY the email without exposing the password
    fireEvent.click(screen.getByRole("button", { name: "Copy MODERATOR email" }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("meera.mod@demo.lostloop.local");
    });

    // 7. Manual Sign In submits with populated values
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/auth/login"))).toHaveLength(1);
    });
  });
});
