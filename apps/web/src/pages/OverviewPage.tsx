import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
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
  const navigate = useNavigate();
  const [quickQuery, setQuickQuery] = useState("");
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

  const handleQuickSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickQuery.trim();
    navigate(trimmed ? `/reports?q=${encodeURIComponent(trimmed)}` : "/reports");
  };

  const badgeInfo = apiBadge();

  return (
    <>
      <section className="ll-hero" aria-label="LostLoop platform overview">
        <div className="ll-hero-content">
          <span className="ll-hero-eyebrow">
            {isAuthenticated && user
              ? `Signed in as ${user.fullName} · ${user.role}`
              : "Community Lost & Found · Multimodal AI"}
          </span>
          <h1 className="ll-hero-title">Find what was lost. Return what was found.</h1>
          <p className="ll-hero-subtitle">
            LostLoop pairs visual &amp; semantic AI matching with private ownership verification
            and two-party handovers — so lost belongings get back to the right person safely.
          </p>

          <form className="ll-hero-search" onSubmit={handleQuickSearch} role="search">
            <label htmlFor="hero-search-input" className="ll-sr-only">
              Search lost and found reports
            </label>
            <input
              id="hero-search-input"
              type="search"
              className="ll-hero-search-input"
              placeholder="Search black wallet, keys, headphones..."
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
            />
            <Button type="submit" variant="primary" size="lg">
              Explore Reports
            </Button>
          </form>

          <div className="ll-hero-actions">
            {isAuthenticated ? (
              <Link to="/reports/new" className="ll-btn ll-btn--navy ll-btn--md">
                Submit a Report
              </Link>
            ) : (
              <Link to="/register" className="ll-btn ll-btn--navy ll-btn--md">
                Create Account
              </Link>
            )}
            <Button
              variant="secondary"
              size="md"
              onClick={() => void fetchHealth()}
              disabled={health.loading}
            >
              {health.loading ? "Checking System..." : "Refresh System Health"}
            </Button>
          </div>
        </div>

        <div className="ll-hero-mosaic" aria-label="How LostLoop works">
          <div className="ll-mosaic-tile ll-mosaic-tile--coral">
            <span className="ll-mosaic-tag">01 · Lost Report</span>
            <h2 className="ll-mosaic-title">Describe &amp; pin details</h2>
            <p className="ll-mosaic-copy">
              Share public clues while keeping private serials or identifiers hidden.
            </p>
          </div>
          <div className="ll-mosaic-tile ll-mosaic-tile--mint">
            <span className="ll-mosaic-tag">02 · Found Item</span>
            <h2 className="ll-mosaic-title">Snap a clear photo</h2>
            <p className="ll-mosaic-copy">
              Upload photos of found items so owners can spot and claim them fast.
            </p>
          </div>
          <div className="ll-mosaic-tile ll-mosaic-tile--violet">
            <span className="ll-mosaic-tag">03 · AI Matching</span>
            <h2 className="ll-mosaic-title">Text + image leads</h2>
            <p className="ll-mosaic-copy">
              Vector search surfaces relevant leads with transparent signal breakdowns.
            </p>
          </div>
          <div className="ll-mosaic-tile ll-mosaic-tile--yellow">
            <span className="ll-mosaic-tag">04 · Safe Return</span>
            <h2 className="ll-mosaic-title">Verify &amp; hand over</h2>
            <p className="ll-mosaic-copy">
              Private claim review followed by two-party return confirmation.
            </p>
          </div>
        </div>
      </section>

      <div className="ll-grid">
        <Card className="ll-col-7 ll-card--expressive">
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

        <Card className="ll-col-5 ll-card--ai">
          <CardHeader>
            <div>
              <CardTitle>Lost &amp; Found Marketplace</CardTitle>
              <CardDescription>
                Browse open reports, check AI match leads, or verify an ownership claim.
              </CardDescription>
            </div>
            <Badge tone="ok">Active</Badge>
          </CardHeader>
          <p className="ll-card-description">
            AI suggestions act as assistive leads only — final ownership is always verified by
            private evidence and confirmed by both parties at handover.
          </p>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: "auto" }}>
            <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
              Browse Reports
            </Link>
            <Link to="/reports/new" className="ll-btn ll-btn--primary ll-btn--sm">
              Submit Report
            </Link>
            {isAuthenticated ? (
              <Link to="/matches" className="ll-btn ll-btn--navy ll-btn--sm">
                View AI Matches
              </Link>
            ) : null}
          </div>
        </Card>
      </div>
    </>
  );
}
