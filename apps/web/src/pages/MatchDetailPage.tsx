import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { MatchItem } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, resolveApiAssetUrl } from "../lib/api-client.js";
import { matchStatusTone } from "./MatchesPage.js";

function formatPct(val: number | null): string {
  if (val === null) return "Not available";
  return `${Math.round(val * 100)}%`;
}

export function MatchDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { accessToken } = useAuth();

  const [match, setMatch] = useState<MatchItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadMatch = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<MatchItem>(`/matches/${id}`, { accessToken });
      setMatch(data);
      if (data.status === "SUGGESTED") {
        const viewed = await apiRequest<MatchItem>(`/matches/${id}/viewed`, {
          method: "PATCH",
          accessToken,
        });
        setMatch(viewed);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load match details.");
    } finally {
      setLoading(false);
    }
  }, [id, accessToken]);

  useEffect(() => {
    void loadMatch();
  }, [loadMatch]);

  const handleDismiss = async () => {
    if (!match) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<MatchItem>(`/matches/${match.id}/dismiss`, {
        method: "PATCH",
        accessToken,
      });
      setMatch(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to dismiss match.");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <p className="ll-card-description" role="status">
          Loading match comparison...
        </p>
      </Card>
    );
  }

  if (error && !match) {
    return (
      <Card>
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
        <Link to="/matches" className="ll-btn ll-btn--secondary ll-btn--sm">
          Back to Matches
        </Link>
      </Card>
    );
  }

  if (!match) return null;

  const scorePct = Math.round(match.relevanceScore * 100);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <Link to="/matches" className="ll-link" style={{ fontSize: 13.5 }}>
          ← Back to AI Match Suggestions
        </Link>
      </div>

      {error ? (
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
      ) : null}

      <Card className="ll-card--ai">
        <CardHeader>
          <div>
            <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <Badge tone="ok">{scorePct}% Match Relevance Score</Badge>
              <Badge tone={matchStatusTone(match.status)}>{match.status.replace("_", " ")}</Badge>
              <Badge tone="neutral">
                {scorePct >= 75 ? "Strong Lead" : scorePct >= 50 ? "Good Lead" : "Possible Lead"}
              </Badge>
            </div>
            <CardTitle>Side-by-Side Match Comparison</CardTitle>
            <CardDescription>
              This score reflects similarity across available text, visual, attribute, and
              spatiotemporal signals — it is not a guarantee of ownership.
            </CardDescription>
            <div
              className="ll-score-bar-track"
              aria-label={`Match score ${scorePct} percent`}
              style={{ marginTop: 10, maxWidth: 320 }}
            >
              <div
                className="ll-score-bar-fill"
                style={{ width: `${Math.min(100, Math.max(0, scorePct))}%` }}
              />
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {match.perspective === "LOST_OWNER" &&
            match.foundReport.status === "OPEN" &&
            match.status !== "CLAIM_SUBMITTED" &&
            match.status !== "RESOLVED" ? (
              <Link
                to={`/reports/${match.foundReport.id}/claim`}
                className="ll-btn ll-btn--primary ll-btn--sm"
              >
                Claim This Found Item
              </Link>
            ) : null}
            {match.status === "SUGGESTED" || match.status === "VIEWED" ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void handleDismiss()}
              >
                Dismiss Match
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <div className="ll-grid">
          <Card className="ll-col-6">
            <CardHeader>
              <div>
                <span className="ll-badge ll-badge--lost">LOST REPORT</span>
                <div style={{ marginTop: 8 }}>
                  <CardTitle>{match.lostReport.title}</CardTitle>
                </div>
                <CardDescription>
                  {match.lostReport.locationDescription} · {match.lostReport.incidentDate}
                </CardDescription>
              </div>
              <Link
                to={`/reports/${match.lostReport.id}`}
                className="ll-btn ll-btn--secondary ll-btn--sm"
              >
                Open Report
              </Link>
            </CardHeader>
            {match.lostReport.images[0] ? (
              <img
                src={resolveApiAssetUrl(match.lostReport.images[0].url)}
                alt={match.lostReport.title}
                className="ll-gallery-img"
              />
            ) : null}
            <p style={{ margin: 0 }}>{match.lostReport.description}</p>
            <ul className="ll-kv-list">
              <li className="ll-kv-row">
                <span>Brand</span>
                <span>{match.lostReport.itemBrand ?? "Not specified"}</span>
              </li>
              <li className="ll-kv-row">
                <span>Color</span>
                <span>{match.lostReport.itemColor ?? "Not specified"}</span>
              </li>
            </ul>
          </Card>

          <Card className="ll-col-6">
            <CardHeader>
              <div>
                <span className="ll-badge ll-badge--found">FOUND REPORT</span>
                <div style={{ marginTop: 8 }}>
                  <CardTitle>{match.foundReport.title}</CardTitle>
                </div>
                <CardDescription>
                  {match.foundReport.locationDescription} · {match.foundReport.incidentDate}
                </CardDescription>
              </div>
              <Link
                to={`/reports/${match.foundReport.id}`}
                className="ll-btn ll-btn--secondary ll-btn--sm"
              >
                Open Report
              </Link>
            </CardHeader>
            {match.foundReport.images[0] ? (
              <img
                src={resolveApiAssetUrl(match.foundReport.images[0].url)}
                alt={match.foundReport.title}
                className="ll-gallery-img"
              />
            ) : null}
            <p style={{ margin: 0 }}>{match.foundReport.description}</p>
            <ul className="ll-kv-list">
              <li className="ll-kv-row">
                <span>Brand</span>
                <span>{match.foundReport.itemBrand ?? "Not specified"}</span>
              </li>
              <li className="ll-kv-row">
                <span>Color</span>
                <span>{match.foundReport.itemColor ?? "Not specified"}</span>
              </li>
            </ul>
          </Card>
        </div>
      </Card>

      <div className="ll-grid">
        <Card className="ll-col-7">
          <CardHeader>
            <div>
              <CardTitle>Why These Reports Matched</CardTitle>
              <CardDescription>Explainable signal contributions.</CardDescription>
            </div>
          </CardHeader>
          {match.explanations.length === 0 ? (
            <p className="ll-card-description">No dominant explanation factors recorded.</p>
          ) : (
            <ul className="ll-kv-list">
              {match.explanations.map((exp, idx) => (
                <li key={`${exp.signal}-${idx}`} className="ll-kv-row">
                  <span>{exp.reason}</span>
                  <Badge tone="neutral">{exp.signal.toUpperCase()}</Badge>
                </li>
              ))}
            </ul>
          )}

          {match.missingSignals.length > 0 ? (
            <div className="ll-alert ll-alert--ok">
              <strong>Missing or Unavailable Signals:</strong>{" "}
              {match.missingSignals.map((s) => s.replace(/_/g, " ")).join(", ")}. Weights were
              re-normalized across available signals.
            </div>
          ) : null}
        </Card>

        <Card className="ll-col-5">
          <CardHeader>
            <div>
              <CardTitle>Component Scores</CardTitle>
              <CardDescription>Normalized per-signal similarity breakdown.</CardDescription>
            </div>
          </CardHeader>
          <ul className="ll-kv-list">
            <li className="ll-kv-row">
              <span>Semantic Text</span>
              <span className="ll-mono">{formatPct(match.scores.textScore)}</span>
            </li>
            <li className="ll-kv-row">
              <span>Visual Image</span>
              <span className="ll-mono">{formatPct(match.scores.imageScore)}</span>
            </li>
            <li className="ll-kv-row">
              <span>Category</span>
              <span className="ll-mono">{formatPct(match.scores.categoryScore)}</span>
            </li>
            <li className="ll-kv-row">
              <span>Brand / Color</span>
              <span className="ll-mono">{formatPct(match.scores.attributeScore)}</span>
            </li>
            <li className="ll-kv-row">
              <span>Geography</span>
              <span className="ll-mono">{formatPct(match.scores.geoScore)}</span>
            </li>
            <li className="ll-kv-row">
              <span>Temporal</span>
              <span className="ll-mono">{formatPct(match.scores.temporalScore)}</span>
            </li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
