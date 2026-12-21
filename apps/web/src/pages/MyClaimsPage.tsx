import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { ClaimStatus, ClaimSummary } from "@lostloop/shared";
import { Badge, type BadgeTone } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

export function statusBadgeTone(status: ClaimStatus): BadgeTone {
  if (status === "APPROVED") return "ok";
  if (status === "PENDING") return "warn";
  if (status === "REJECTED") return "error";
  return "neutral";
}

export function MyClaimsPage() {
  const { accessToken } = useAuth();
  const [filter, setFilter] = useState<"ALL" | ClaimStatus>("ALL");
  const [claims, setClaims] = useState<ClaimSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadClaims = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = filter === "ALL" ? "" : `?status=${filter}`;
      const data = await apiRequest<ClaimSummary[]>(`/claims/mine${query}`, { accessToken });
      setClaims(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load your claims.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, filter]);

  useEffect(() => {
    void loadClaims();
  }, [loadClaims]);

  const handleWithdraw = async (claimId: string) => {
    setBusyId(claimId);
    setError(null);
    try {
      await apiRequest(`/claims/${claimId}/withdraw`, {
        method: "PATCH",
        accessToken,
      });
      await loadClaims();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to withdraw claim.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="ll-page-banner">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--lost" style={{ marginBottom: 8 }}>
              Claimant Tracker
            </span>
            <CardTitle>My Claims</CardTitle>
            <CardDescription>
              Track the status of ownership claims you have submitted.
            </CardDescription>
          </div>
          <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
            Browse Found Items
          </Link>
        </CardHeader>

        <div className="ll-tab-bar">
          {(["ALL", "PENDING", "APPROVED", "REJECTED", "WITHDRAWN"] as const).map((tab) => (
            <Button
              key={tab}
              size="sm"
              variant={filter === tab ? "navy" : "secondary"}
              onClick={() => setFilter(tab)}
            >
              {tab === "ALL" ? "All" : tab.charAt(0) + tab.slice(1).toLowerCase()}
            </Button>
          ))}
        </div>
      </section>

      {error ? (
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
      ) : null}

      {loading ? (
        <Card>
          <p className="ll-card-description" role="status">
            Loading your claims...
          </p>
        </Card>
      ) : claims.length === 0 ? (
        <EmptyState
          icon="0"
          title="No claims found"
          description={`You do not have any ${filter === "ALL" ? "" : filter.toLowerCase() + " "}claims.`}
          action={
            <Link to="/reports" className="ll-btn ll-btn--primary ll-btn--sm">
              Browse Found Items
            </Link>
          }
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {claims.map((claim) => (
            <Card key={claim.id}>
              <CardHeader>
                <div>
                  <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                    <Badge tone={statusBadgeTone(claim.status)}>{claim.status}</Badge>
                    {claim.linkedLostReportTitle ? (
                      <Badge tone="neutral">Linked: {claim.linkedLostReportTitle}</Badge>
                    ) : null}
                  </div>
                  <CardTitle>
                    <Link to={`/claims/${claim.id}`} className="ll-link" style={{ color: "inherit" }}>
                      {claim.reportTitle}
                    </Link>
                  </CardTitle>
                  <CardDescription>
                    {claim.reportLocation} · Submitted{" "}
                    {new Date(claim.submittedAt).toLocaleDateString()}
                  </CardDescription>
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Link to={`/claims/${claim.id}`} className="ll-btn ll-btn--secondary ll-btn--sm">
                    View Details
                  </Link>
                  {claim.status === "PENDING" ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId === claim.id}
                      onClick={() => void handleWithdraw(claim.id)}
                    >
                      Withdraw
                    </Button>
                  ) : null}
                </div>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
