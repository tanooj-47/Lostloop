import { useCallback, useEffect, useState } from "react";
import type { ApiSuccessResponse, HealthReport } from "@lostloop/shared";
import { Badge, type BadgeTone } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import type { NavSection } from "../components/layout/Navbar.js";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000/api/v1";

interface HealthState {
  loading: boolean;
  report: HealthReport | null;
  error: string | null;
}

export interface OverviewPageProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
}

export function OverviewPage({ activeSection, onNavigate }: OverviewPageProps) {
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
        <span className="ll-hero-eyebrow">Phase 1 Foundation · Workspace Ready</span>
        <h1 className="ll-hero-title">Find what was lost. Return what was found.</h1>
        <p className="ll-hero-subtitle">
          LostLoop is an AI-assisted lost-and-found platform combining geospatial search with
          multimodal vector matching. This workspace establishes the core application shell,
          validated API gateway, PostgreSQL + pgvector + PostGIS database, Redis queue backend, and
          FastAPI AI service foundation.
        </p>
        <div className="ll-hero-actions">
          <Button variant="primary" onClick={() => void fetchHealth()} disabled={health.loading}>
            {health.loading ? "Checking System..." : "Refresh System Health"}
          </Button>
          <Button variant="navy" onClick={() => onNavigate("architecture")}>
            View Architecture
          </Button>
        </div>
      </section>

      {activeSection === "reports" || activeSection === "matches" ? (
        <Card className="ll-col-12" style={{ marginBottom: 20 }}>
          <CardHeader>
            <div>
              <CardTitle>
                {activeSection === "reports"
                  ? "Lost & Found Reports (Planned for Phase 2)"
                  : "AI Vector Matching (Planned for Phase 3+)"}
              </CardTitle>
              <CardDescription>
                This module is intentionally not enabled in Phase 1. No placeholder data is shown.
              </CardDescription>
            </div>
            <Badge tone="neutral">Phase 2+</Badge>
          </CardHeader>
          <div>
            <Button variant="secondary" size="sm" onClick={() => onNavigate("overview")}>
              Return to Overview
            </Button>
          </div>
        </Card>
      ) : null}

      <div className="ll-grid">
        <Card className="ll-col-7">
          <CardHeader>
            <div>
              <CardTitle>Backend &amp; Database Connectivity</CardTitle>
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
              <CardTitle>Design System Controls</CardTitle>
              <CardDescription>
                Reusable Phase 1 form and action primitives ready for upcoming workflows.
              </CardDescription>
            </div>
            <Badge tone="neutral">UI Kit</Badge>
          </CardHeader>
          <Input
            label="Quick Lookup (Disabled in Phase 1)"
            placeholder="Search lost or found reports..."
            hint="Report ingestion and search launch in Phase 2."
            disabled
          />
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <Button variant="primary" size="sm" disabled>
              Report Lost Item
            </Button>
            <Button variant="secondary" size="sm" disabled>
              Report Found Item
            </Button>
          </div>
        </Card>

        <Card className="ll-col-4">
          <CardHeader>
            <div>
              <CardTitle>API Gateway</CardTitle>
              <CardDescription>Node.js · Express · TypeScript</CardDescription>
            </div>
            <Badge tone="ok">Phase 1</Badge>
          </CardHeader>
          <p className="ll-card-description">
            Versioned <span className="ll-mono">/api/v1</span> routing, Zod env validation, Pino
            structured request logging, Helmet, CORS, and graceful shutdown.
          </p>
        </Card>

        <Card className="ll-col-4">
          <CardHeader>
            <div>
              <CardTitle>Data &amp; Queue Layer</CardTitle>
              <CardDescription>PostgreSQL 16 · pgvector · PostGIS · Redis</CardDescription>
            </div>
            <Badge tone="ok">Phase 1</Badge>
          </CardHeader>
          <p className="ll-card-description">
            Reproducible Docker Compose stack with version-controlled SQL migrations and pooled
            database health checks.
          </p>
        </Card>

        <Card className="ll-col-4">
          <CardHeader>
            <div>
              <CardTitle>AI Service</CardTitle>
              <CardDescription>Python · FastAPI · Pydantic</CardDescription>
            </div>
            <Badge tone="ok">Phase 1</Badge>
          </CardHeader>
          <p className="ll-card-description">
            Independent FastAPI service with <span className="ll-mono">/health</span>, structured
            JSON logging, and modular text/image embedding interfaces.
          </p>
        </Card>
      </div>
    </>
  );
}
