import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError } from "../lib/api-client.js";

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTarget = (location.state as { from?: string } | null)?.from ?? "/profile";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNeedsVerification(false);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }

    setSubmitting(true);
    try {
      await login({ email, password });
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        if (err.code === "EMAIL_NOT_VERIFIED") {
          setNeedsVerification(true);
        }
      } else {
        setError("Unable to sign in right now.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ll-auth-split">
      <aside className="ll-auth-aside" aria-label="Welcome back to LostLoop">
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <span className="ll-auth-aside-badge">Verified Community Access</span>
          <h2 style={{ margin: 0, fontSize: 28, lineHeight: 1.15 }}>
            Pick up right where you left off.
          </h2>
          <p style={{ margin: 0, fontSize: 14.5, opacity: 0.88, lineHeight: 1.6 }}>
            Track your active lost and found reports, inspect AI match leads, review private
            ownership claims, and confirm physical handovers.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <span className="ll-badge ll-badge--lost">Lost &amp; Found Reports</span>
          <span className="ll-badge ll-badge--ai">AI Vector Leads</span>
          <span className="ll-badge ll-badge--found">Two-Party Handovers</span>
        </div>
      </aside>

      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <CardTitle>Sign in to LostLoop</CardTitle>
            <CardDescription>Access your verified LostLoop account and profile.</CardDescription>
          </div>
        </CardHeader>

        {error ? (
          <div className="ll-alert ll-alert--error" role="alert">
            <div>{error}</div>
            {needsVerification ? (
              <div style={{ marginTop: 8 }}>
                <Link to="/verify-email" className="ll-link">
                  Verify or resend verification email
                </Link>
              </div>
            ) : null}
          </div>
        ) : null}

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
          <Input
            label="Password"
            type="password"
            name="password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
          <Button type="submit" variant="primary" size="lg" disabled={submitting}>
            {submitting ? "Signing In..." : "Sign In"}
          </Button>
        </form>

        <div className="ll-auth-links">
          <Link to="/forgot-password" className="ll-link">
            Forgot password?
          </Link>
          <span>
            New to LostLoop?{" "}
            <Link to="/register" className="ll-link">
              Create account
            </Link>
          </span>
        </div>
      </Card>
    </div>
  );
}
