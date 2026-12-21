import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError } from "../lib/api-client.js";

function validateRegistration(input: {
  fullName: string;
  email: string;
  password: string;
  confirmPassword: string;
}): string | null {
  if (input.fullName.trim().length < 2) {
    return "Full name must be at least 2 characters.";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    return "Please enter a valid email address.";
  }
  if (input.password.length < 8) {
    return "Password must be at least 8 characters long.";
  }
  if (!/[A-Z]/.test(input.password) || !/[a-z]/.test(input.password) || !/[0-9]/.test(input.password)) {
    return "Password must include uppercase, lowercase, and numeric characters.";
  }
  if (input.password !== input.confirmPassword) {
    return "Passwords do not match.";
  }
  return null;
}

export function RegisterPage() {
  const { register } = useAuth();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const validationError = validateRegistration({
      fullName,
      email,
      password,
      confirmPassword,
    });
    if (validationError) {
      setError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const res = await register({ fullName, email, password });
      setSuccessMessage(res.message);
      setPassword("");
      setConfirmPassword("");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Unable to complete registration.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ll-auth-split">
      <aside className="ll-auth-aside" aria-label="Why verify your LostLoop account">
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <span className="ll-auth-aside-badge">Trust &amp; Safety First</span>
          <h2 style={{ margin: 0, fontSize: 28, lineHeight: 1.15 }}>
            Join a safer lost-and-found loop.
          </h2>
          <p style={{ margin: 0, fontSize: 14.5, opacity: 0.88, lineHeight: 1.6 }}>
            Email verification keeps ownership claims accountable and protects private identifying
            details from public exposure.
          </p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13.5 }}>
          <span>● Upload item photos &amp; location clues</span>
          <span>● Receive AI match notifications</span>
          <span>● Confirm returns with two-party handovers</span>
        </div>
      </aside>

      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <CardTitle>Create your LostLoop account</CardTitle>
            <CardDescription>
              Register with your email address to verify your identity and manage your profile.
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
            <Link to="/verify-email" className="ll-link">
              Go to Email Verification
            </Link>
          </div>
        ) : (
          <form className="ll-form" onSubmit={(e) => void handleSubmit(e)} noValidate>
            <Input
              label="Full Name"
              type="text"
              name="fullName"
              placeholder="Alex Rivera"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              autoComplete="name"
              required
            />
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
              placeholder="At least 8 characters"
              hint="Include at least 1 uppercase letter, 1 lowercase letter, and 1 number."
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
            <Input
              label="Confirm Password"
              type="password"
              name="confirmPassword"
              placeholder="Re-enter your password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
            <Button type="submit" variant="primary" size="lg" disabled={submitting}>
              {submitting ? "Creating Account..." : "Create Account"}
            </Button>
          </form>
        )}

        <div className="ll-auth-links">
          <span>
            Already have an account?{" "}
            <Link to="/login" className="ll-link">
              Sign in
            </Link>
          </span>
          <Link to="/verify-email" className="ll-link">
            Verify email
          </Link>
        </div>
      </Card>
    </div>
  );
}
