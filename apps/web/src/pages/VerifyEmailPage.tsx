import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { MessageResponse } from "@lostloop/shared";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

const verificationRequests = new Map<string, Promise<MessageResponse>>();

function verifyTokenOnce(token: string): Promise<MessageResponse> {
  const existing = verificationRequests.get(token);
  if (existing) {
    return existing;
  }
  const promise = apiRequest<MessageResponse>("/auth/verify-email", {
    method: "POST",
    body: { token },
  });
  verificationRequests.set(token, promise);
  return promise;
}

export function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const tokenFromUrl = searchParams.get("token") ?? "";

  const [status, setStatus] = useState<"idle" | "verifying" | "verified" | "error">(
    tokenFromUrl ? "verifying" : "idle",
  );
  const [message, setMessage] = useState<string | null>(null);
  const [resendEmail, setResendEmail] = useState("");
  const [resendSubmitting, setResendSubmitting] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!tokenFromUrl) {
      return;
    }

    let active = true;
    void (async () => {
      setStatus("verifying");
      setMessage(null);
      try {
        const res = await verifyTokenOnce(tokenFromUrl);
        if (active) {
          setStatus("verified");
          setMessage(res.message);
        }
      } catch (err) {
        if (active) {
          setStatus("error");
          setMessage(
            err instanceof ApiClientError ? err.message : "Email verification failed.",
          );
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [tokenFromUrl]);

  const handleResend = async (e: FormEvent) => {
    e.preventDefault();
    setResendMessage(null);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resendEmail.trim())) {
      setResendMessage("Please enter a valid email address.");
      return;
    }

    setResendSubmitting(true);
    try {
      const res = await apiRequest<MessageResponse>("/auth/resend-verification", {
        method: "POST",
        body: { email: resendEmail },
      });
      setResendMessage(res.message);
    } catch (err) {
      setResendMessage(
        err instanceof ApiClientError ? err.message : "Unable to resend verification email.",
      );
    } finally {
      setResendSubmitting(false);
    }
  };

  return (
    <div className="ll-auth-wrap">
      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--found" style={{ marginBottom: 8 }}>
              Identity Check
            </span>
            <CardTitle>Email Verification</CardTitle>
            <CardDescription>
              Verify your email address to activate sign-in for your LostLoop account.
            </CardDescription>
          </div>
        </CardHeader>

        {status === "verifying" ? (
          <p className="ll-card-description" role="status">
            Verifying your email token...
          </p>
        ) : null}

        {status === "verified" && message ? (
          <div className="ll-alert ll-alert--ok" role="status">
            <p style={{ margin: "0 0 8px" }}>{message}</p>
            <Link to="/login" className="ll-link">
              Proceed to Sign In
            </Link>
          </div>
        ) : null}

        {status === "error" && message ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {message}
          </div>
        ) : null}

        {status !== "verified" ? (
          <form className="ll-form" onSubmit={(e) => void handleResend(e)} noValidate>
            <Input
              label="Resend Verification Email"
              type="email"
              name="email"
              placeholder="alex@example.com"
              value={resendEmail}
              onChange={(e) => setResendEmail(e.target.value)}
              required
            />
            {resendMessage ? (
              <div className="ll-alert ll-alert--ok" role="status">
                {resendMessage}
              </div>
            ) : null}
            <Button type="submit" variant="secondary" disabled={resendSubmitting}>
              {resendSubmitting ? "Sending..." : "Resend Verification Link"}
            </Button>
          </form>
        ) : null}
      </Card>
    </div>
  );
}
