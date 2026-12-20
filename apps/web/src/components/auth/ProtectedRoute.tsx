import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Card, CardDescription, CardHeader, CardTitle } from "../ui/Card.js";
import { useAuth } from "../../context/AuthContext.js";

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated, isInitializing } = useAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Restoring session...</CardTitle>
            <CardDescription>Verifying your LostLoop authentication state.</CardDescription>
          </div>
        </CardHeader>
      </Card>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <>{children}</>;
}

export function StaffRoute({ children }: { children: ReactNode }) {
  const { isAuthenticated, isInitializing, user } = useAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Restoring session...</CardTitle>
            <CardDescription>Verifying your LostLoop authentication state.</CardDescription>
          </div>
        </CardHeader>
      </Card>
    );
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (user.role !== "ADMIN" && user.role !== "MODERATOR") {
    return (
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Access Denied</CardTitle>
            <CardDescription>
              Administrator or Moderator privileges are required to view this area.
            </CardDescription>
          </div>
        </CardHeader>
      </Card>
    );
  }

  return <>{children}</>;
}
