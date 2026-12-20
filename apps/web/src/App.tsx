import { BrowserRouter, Route, Routes } from "react-router-dom";
import { ProtectedRoute, StaffRoute } from "./components/auth/ProtectedRoute.js";
import { ErrorBoundary } from "./components/ErrorBoundary.js";
import { AppShell } from "./components/layout/AppShell.js";
import { AuthProvider } from "./context/AuthContext.js";
import { AdminConsolePage } from "./pages/AdminConsolePage.js";
import { ClaimDetailPage } from "./pages/ClaimDetailPage.js";
import { ClaimsReceivedPage } from "./pages/ClaimsReceivedPage.js";
import { CreateReportPage } from "./pages/CreateReportPage.js";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage.js";
import { HandoverDetailPage } from "./pages/HandoverDetailPage.js";
import { HandoversPage } from "./pages/HandoversPage.js";
import { LoginPage } from "./pages/LoginPage.js";
import { MatchDetailPage } from "./pages/MatchDetailPage.js";
import { MatchesPage } from "./pages/MatchesPage.js";
import { MyClaimsPage } from "./pages/MyClaimsPage.js";
import { MyReportsPage } from "./pages/MyReportsPage.js";
import { NotFoundPage } from "./pages/NotFoundPage.js";
import { OverviewPage } from "./pages/OverviewPage.js";
import { ProfilePage } from "./pages/ProfilePage.js";
import { RegisterPage } from "./pages/RegisterPage.js";
import { ReportDetailPage } from "./pages/ReportDetailPage.js";
import { ReportsExplorerPage } from "./pages/ReportsExplorerPage.js";
import { ResetPasswordPage } from "./pages/ResetPasswordPage.js";
import { SubmitClaimPage } from "./pages/SubmitClaimPage.js";
import { VerifyEmailPage } from "./pages/VerifyEmailPage.js";

export function AppRoutes() {
  return (
    <ErrorBoundary>
      <AppShell>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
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
        <Route
          path="/handovers"
          element={
            <ProtectedRoute>
              <HandoversPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/handovers/:id"
          element={
            <ProtectedRoute>
              <HandoverDetailPage />
            </ProtectedRoute>
          }
        />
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
        <Route
          path="/admin"
          element={
            <StaffRoute>
              <AdminConsolePage />
            </StaffRoute>
          }
        />
        <Route
          path="/admin/:tab"
          element={
            <StaffRoute>
              <AdminConsolePage />
            </StaffRoute>
          }
        />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
    </ErrorBoundary>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
