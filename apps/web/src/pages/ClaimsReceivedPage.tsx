import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { ClaimStatus, ClaimSummary } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";
import { statusBadgeTone } from "./MyClaimsPage.js";

export function ClaimsReceivedPage() {
  const { accessToken } = useAuth();
  const [filter, setFilter] = useState<"ALL" | ClaimStatus>("ALL");
  const [claims, setClaims] = useState<ClaimSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReceived = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = filter === "ALL" ? "" : `?status=${filter}`;
      const data = await apiRequest<ClaimSummary[]>(`/claims/received${query}`, { accessToken });
      setClaims(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load received claims.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, filter]);

  useEffect(() => {
    void loadReceived();
  }, [loadReceived]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="ll-page-banner ll-page-banner--mint">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--found" style={{ marginBottom: 8 }}>
              Finder Review Inbox
            </span>
            <CardTitle>Claims Received</CardTitle>
            <CardDescription>
              Review ownership claims submitted against your FOUND item reports.
            </CardDescription>
          </div>
          <Link to="/reports/mine" className="ll-btn ll-btn--secondary ll-btn--sm">
            My Reports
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
            Loading received claims...
          </p>
        </Card>
      ) : claims.length === 0 ? (
        <EmptyState
          icon="0"
          title="No claims received"
          description={`No ${filter === "ALL" ? "" : filter.toLowerCase() + " "}claims have been submitted against your FOUND reports yet.`}
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {claims.map((claim) => (
            <Card key={claim.id}>
              <CardHeader>
                <div>
                  <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                    <Badge tone={statusBadgeTone(claim.status)}>{claim.status}</Badge>
                    <Badge tone="neutral">Claimant: {claim.claimantName}</Badge>
                  </div>
                  <CardTitle>{claim.reportTitle}</CardTitle>
                  <CardDescription>
                    {claim.reportLocation} · Submitted{" "}
                    {new Date(claim.submittedAt).toLocaleDateString()}
                  </CardDescription>
                </div>

                <Link to={`/claims/${claim.id}`} className="ll-btn ll-btn--primary ll-btn--sm">
                  {claim.status === "PENDING" ? "Review Claim" : "View Decision"}
                </Link>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
