import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  REPORT_CATEGORIES,
  type MatchItem,
  type MatchStatus,
  type PaginatedMatches,
} from "@lostloop/shared";
import { Badge, type BadgeTone } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, resolveApiAssetUrl } from "../lib/api-client.js";

const CATEGORY_LABELS = new Map(REPORT_CATEGORIES.map((c) => [c.value, c.label]));

export function matchStatusTone(status: MatchStatus): BadgeTone {
  if (status === "SUGGESTED") return "ok";
  if (status === "CLAIM_SUBMITTED") return "warn";
  if (status === "DISMISSED" || status === "RESOLVED") return "neutral";
  return "neutral";
}

export function MatchesPage() {
  const { accessToken } = useAuth();
  const [statusFilter, setStatusFilter] = useState<"ALL" | MatchStatus>("ALL");
  const [sort, setSort] = useState<"relevance" | "newest">("relevance");
  const [page, setPage] = useState(1);

  const [data, setData] = useState<PaginatedMatches | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadMatches = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== "ALL") params.set("status", statusFilter);
      params.set("sort", sort);
      params.set("page", String(page));
      params.set("limit", "10");

      const res = await apiRequest<PaginatedMatches>(`/matches?${params.toString()}`, {
        accessToken,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load AI matches.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, statusFilter, sort, page]);

  useEffect(() => {
    void loadMatches();
  }, [loadMatches]);

  const handleDismiss = async (matchId: string) => {
    setBusyId(matchId);
    setError(null);
    try {
      await apiRequest<MatchItem>(`/matches/${matchId}/dismiss`, {
        method: "PATCH",
        accessToken,
      });
      await loadMatches();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to dismiss match.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Card className="ll-card--ai">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--ai" style={{ marginBottom: 8 }}>
              Multimodal Vector Matching
            </span>
            <CardTitle>AI Match Suggestions</CardTitle>
            <CardDescription>
              Potential LOST and FOUND matches ranked by semantic, visual, attribute, and
              spatiotemporal relevance scores. Suggestions are leads only and do not prove ownership.
            </CardDescription>
          </div>
          <div className="ll-field" style={{ minWidth: 160 }}>
            <label htmlFor="match-sort" className="ll-field-label">
              Sort
            </label>
            <select
              id="match-sort"
              className="ll-select"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as "relevance" | "newest");
                setPage(1);
              }}
            >
              <option value="relevance">Highest Match Score</option>
              <option value="newest">Newest First</option>
            </select>
          </div>
        </CardHeader>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {(
            ["ALL", "SUGGESTED", "VIEWED", "CLAIM_SUBMITTED", "DISMISSED", "RESOLVED"] as const
          ).map((tab) => (
            <Button
              key={tab}
              size="sm"
              variant={statusFilter === tab ? "navy" : "secondary"}
              onClick={() => {
                setStatusFilter(tab);
                setPage(1);
              }}
            >
              {tab === "ALL" ? "All" : tab.replace("_", " ")}
            </Button>
          ))}
        </div>
      </Card>

      {error ? (
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
      ) : loading ? (
        <Card>
          <p className="ll-card-description" role="status">
            Loading AI match suggestions...
          </p>
        </Card>
      ) : !data || data.items.length === 0 ? (
        <EmptyState
          icon="AI"
          title="No match suggestions found"
          description="Matches are generated automatically when open LOST and FOUND reports share compatible attributes."
          action={
            <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
              Browse Reports
            </Link>
          }
        />
      ) : (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {data.items.map((match) => {
              const candidate =
                match.perspective === "LOST_OWNER" ? match.foundReport : match.lostReport;
              const ownReport =
                match.perspective === "LOST_OWNER" ? match.lostReport : match.foundReport;
              const thumb = candidate.images[0];
              const scorePct = Math.round(match.relevanceScore * 100);
              const catLabel = CATEGORY_LABELS.get(candidate.category) ?? candidate.category;

              return (
                <Card key={match.id}>
                  <CardHeader>
                    <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
                      {thumb ? (
                        <img
                          src={resolveApiAssetUrl(thumb.url)}
                          alt={candidate.title}
                          style={{
                            width: 84,
                            height: 84,
                            objectFit: "cover",
                            borderRadius: 8,
                            flexShrink: 0,
                          }}
                        />
                      ) : null}
                      <div>
                        <div
                          style={{
                            display: "flex",
                            gap: 8,
                            marginBottom: 6,
                            flexWrap: "wrap",
                            alignItems: "center",
                          }}
                        >
                          <Badge tone="ok">{scorePct}% Match Score</Badge>
                          <Badge tone={matchStatusTone(match.status)}>
                            {match.status.replace("_", " ")}
                          </Badge>
                          <span
                            className={`ll-badge ${
                              candidate.reportType === "LOST"
                                ? "ll-badge--lost"
                                : "ll-badge--found"
                            }`}
                          >
                            Matched {candidate.reportType}
                          </span>
                        </div>
                        <CardTitle>
                          <Link
                            to={`/matches/${match.id}`}
                            className="ll-link"
                            style={{ color: "inherit" }}
                          >
                            {candidate.title}
                          </Link>
                        </CardTitle>
                        <CardDescription>
                          {catLabel} · {candidate.locationDescription} · {candidate.incidentDate} ·
                          For your {ownReport.reportType} report:{" "}
                          <strong>{ownReport.title}</strong>
                        </CardDescription>
                        <div
                          className="ll-score-bar-track"
                          aria-label={`Match score ${scorePct} percent`}
                          style={{ margin: "10px 0 8px", maxWidth: 260 }}
                        >
                          <div
                            className="ll-score-bar-fill"
                            style={{ width: `${Math.min(100, Math.max(0, scorePct))}%` }}
                          />
                        </div>
                        {match.explanations.length > 0 ? (
                          <p
                            style={{
                              margin: "8px 0 0",
                              fontSize: 13,
                              color: "var(--ll-text-secondary)",
                            }}
                          >
                            {match.explanations.map((e) => e.reason).join(" ")}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <Link
                        to={`/matches/${match.id}`}
                        className="ll-btn ll-btn--primary ll-btn--sm"
                      >
                        Compare Match
                      </Link>
                      {match.status === "SUGGESTED" || match.status === "VIEWED" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busyId === match.id}
                          onClick={() => void handleDismiss(match.id)}
                        >
                          Dismiss
                        </Button>
                      ) : null}
                    </div>
                  </CardHeader>
                </Card>
              );
            })}
          </div>

          <div className="ll-pagination">
            <span style={{ fontSize: 13.5, color: "var(--ll-text-secondary)" }}>
              Page {data.pagination.page} of {data.pagination.totalPages} ({data.pagination.total}{" "}
              total)
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                variant="secondary"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(p - 1, 1))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
