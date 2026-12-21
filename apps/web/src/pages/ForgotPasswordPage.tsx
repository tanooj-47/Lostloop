import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { MessageResponse } from "@lostloop/shared";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<MessageResponse>("/auth/forgot-password", {
        method: "POST",
        body: { email },
      });
      setSuccessMessage(res.message);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to process password reset request.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ll-auth-wrap">
      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--warn" style={{ marginBottom: 8 }}>
              Account Recovery
            </span>
            <CardTitle>Forgot your password?</CardTitle>
            <CardDescription>
              Enter your email address and we will send a single-use password reset link if your
              account exists.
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
            {successMessage}
          </div>
        ) : (
          <form className="ll-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            <Input
              label="Email Address"
              type="email"
              name="email"
              placeholder="alex@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
            />
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Sending Reset Link..." : "Send Reset Link"}
            </Button>
          </form>
        )}

        <div className="ll-auth-links">
          <Link to="/login" className="ll-link">
            Back to Sign In
          </Link>
        </div>
      </Card>
    </div>
  );
}
