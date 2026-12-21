import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { MessageResponse } from "@lostloop/shared";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const tokenFromUrl = searchParams.get("token") ?? "";

  const [token, setToken] = useState(tokenFromUrl);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (token.trim().length < 10) {
      setError("A valid password reset token is required.");
      return;
    }
    if (
      newPassword.length < 8 ||
      !/[A-Z]/.test(newPassword) ||
      !/[a-z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword)
    ) {
      setError(
        "Password must be at least 8 characters and include uppercase, lowercase, and numeric characters.",
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<MessageResponse>("/auth/reset-password", {
        method: "POST",
        body: { token: token.trim(), newPassword },
      });
      setSuccessMessage(res.message);
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Password reset failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ll-auth-wrap">
      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--ai" style={{ marginBottom: 8 }}>
              Security Update
            </span>
            <CardTitle>Set a new password</CardTitle>
            <CardDescription>
              Choose a strong password. All existing active sessions will be signed out.
            </CardDescription>
          </div>
        </CardHeader>

        {error ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {error}
          </div>
        ) : null}

        {successMessage ? (
          <div className="ll-alert ll-alert--ok" role="status">
            <p style={{ margin: "0 0 8px" }}>{successMessage}</p>
            <Link to="/login" className="ll-link">
              Sign in with new password
            </Link>
          </div>
        ) : (
          <form className="ll-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            {!tokenFromUrl ? (
              <Input
                label="Reset Token"
                type="text"
                name="token"
                placeholder="Paste reset token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
              />
            ) : null}
            <Input
              label="New Password"
              type="password"
              name="newPassword"
              placeholder="At least 8 characters"
              hint="Include at least 1 uppercase letter, 1 lowercase letter, and 1 number."
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
            <Input
              label="Confirm New Password"
              type="password"
              name="confirmPassword"
              placeholder="Re-enter your new password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Updating Password..." : "Reset Password"}
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
