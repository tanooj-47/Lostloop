import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { ApiSuccessResponse, HealthReport } from "@lostloop/shared";
import { Badge, type BadgeTone } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { useAuth } from "../context/AuthContext.js";
import { API_BASE_URL } from "../lib/api-client.js";

interface HealthState {
  loading: boolean;
  report: HealthReport | null;
  error: string | null;
}

export function OverviewPage() {
  const { isAuthenticated, user } = useAuth();
  const [health, setHealth] = useState<HealthState>({
    loading: true,
    report: null,
    error: null,
  });

  const fetchHealth = useCallback(async () => {
    setHealth((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const response = await fetch(`${API_BASE_URL}/health`);
      const json = (await response.json()) as ApiSuccessResponse<HealthReport>;
      if (!json.success || !json.data) {
        throw new Error("Unexpected health response format");
      }
      setHealth({ loading: false, report: json.data, error: null });
    } catch (err) {
      setHealth({
        loading: false,
        report: null,
        error: err instanceof Error ? err.message : "Unable to reach API health endpoint",
      });
    }
  }, []);

  useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const apiBadge = (): { tone: BadgeTone; label: string } => {
    if (health.loading) return { tone: "neutral", label: "Checking..." };
    if (health.error || !health.report) return { tone: "error", label: "Unavailable" };
    if (health.report.status === "ok") return { tone: "ok", label: "Healthy" };
    return { tone: "warn", label: "Degraded" };
  };

  const badgeInfo = apiBadge();

  return (
    <>
      <section className="ll-hero" aria-label="LostLoop platform overview">
        <span className="ll-hero-eyebrow">
          {isAuthenticated && user
            ? `Signed in as ${user.fullName} · ${user.role}`
            : "Phase 2 · Authentication & Accounts Ready"}
        </span>
        <h1 className="ll-hero-title">Find what was lost. Return what was found.</h1>
        <p className="ll-hero-subtitle">
          LostLoop is an AI-assisted lost-and-found platform combining geospatial search with
          multimodal vector matching. Sign in or create a verified account to manage your profile
          and prepare for item reporting in upcoming phases.
        </p>
        <div className="ll-hero-actions">
          <Button variant="primary" onClick={() => void fetchHealth()} disabled={health.loading}>
            {health.loading ? "Checking System..." : "Refresh System Health"}
          </Button>
          {isAuthenticated ? (
            <Link to="/profile" className="ll-btn ll-btn--navy ll-btn--md">
              Manage Profile
            </Link>
          ) : (
            <Link to="/register" className="ll-btn ll-btn--navy ll-btn--md">
              Create Account
            </Link>
          )}
        </div>
      </section>

      <div className="ll-grid">
        <Card className="ll-col-7">
          <CardHeader>
            <div>
              <CardTitle>Backend &amp; Infrastructure Connectivity</CardTitle>
              <CardDescription>
                Live probe against <span className="ll-mono">{API_BASE_URL}/health</span>
              </CardDescription>
            </div>
            <Badge tone={badgeInfo.tone}>{badgeInfo.label}</Badge>
          </CardHeader>

          {health.error ? (
            <div className="ll-kv-row" role="status">
              <span>API Status</span>
              <span className="ll-mono">{health.error}</span>
            </div>
          ) : health.report ? (
            <ul className="ll-kv-list">
              <li className="ll-kv-row">
                <span>Service</span>
                <span className="ll-mono">
                  {health.report.service} ({health.report.environment})
                </span>
              </li>
              <li className="ll-kv-row">
                <span>PostgreSQL</span>
                <Badge tone={health.report.checks.database.status === "up" ? "ok" : "error"}>
                  {health.report.checks.database.status.toUpperCase()}
                  {typeof health.report.checks.database.latencyMs === "number"
                    ? ` · ${health.report.checks.database.latencyMs}ms`
                    : ""}
                </Badge>
              </li>
              <li className="ll-kv-row">
                <span>pgvector Extension</span>
                <Badge tone={health.report.checks.database.extensions?.vector ? "ok" : "error"}>
                  {health.report.checks.database.extensions?.vector ? "Enabled" : "Missing"}
                </Badge>
              </li>
              <li className="ll-kv-row">
                <span>PostGIS Extension</span>
                <Badge tone={health.report.checks.database.extensions?.postgis ? "ok" : "error"}>
                  {health.report.checks.database.extensions?.postgis ? "Enabled" : "Missing"}
                </Badge>
              </li>
              <li className="ll-kv-row">
                <span>Redis</span>
                <Badge tone={health.report.checks.redis.status === "up" ? "ok" : "error"}>
                  {health.report.checks.redis.status.toUpperCase()}
                  {typeof health.report.checks.redis.latencyMs === "number"
                    ? ` · ${health.report.checks.redis.latencyMs}ms`
                    : ""}
                </Badge>
              </li>
            </ul>
          ) : (
            <p className="ll-card-description">Contacting API server...</p>
          )}
        </Card>

        <Card className="ll-col-5">
          <CardHeader>
            <div>
              <CardTitle>Lost &amp; Found Reporting</CardTitle>
              <CardDescription>
                Browse community reports or submit a lost or found item with photographs.
              </CardDescription>
            </div>
            <Badge tone="ok">Active</Badge>
          </CardHeader>
          <p className="ll-card-description">
            AI vector matching and ownership claim workflows will be added in Phase 4+.
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
              Browse Reports
            </Link>
            <Link to="/reports/new" className="ll-btn ll-btn--primary ll-btn--sm">
              Submit Report
            </Link>
          </div>
        </Card>
      </div>
    </>
  );
}
