import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { ClaimDetail } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { useAuth } from "../context/AuthContext.js";
import { API_BASE_URL, ApiClientError, apiRequest } from "../lib/api-client.js";
import { statusBadgeTone } from "./MyClaimsPage.js";

function PrivateEvidenceImage({
  url,
  alt,
  accessToken,
}: {
  url: string;
  alt: string;
  accessToken: string | null;
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let created: string | null = null;
    const baseOrigin = API_BASE_URL.replace(/\/api\/v1\/?$/, "");

    void (async () => {
      try {
        const res = await fetch(`${baseOrigin}${url}`, {
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
          credentials: "include",
        });
        if (!res.ok) return;
        const blob = await res.blob();
        created = URL.createObjectURL(blob);
        if (active) setObjectUrl(created);
      } catch {
        // Ignore preview failure
      }
    })();

    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [url, accessToken]);

  if (!objectUrl) {
    return <div className="ll-report-thumb">Loading private evidence...</div>;
  }
  return <img src={objectUrl} alt={alt} className="ll-gallery-img" />;
}

export function ClaimDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { accessToken } = useAuth();

  const [claim, setClaim] = useState<ClaimDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reviewerNotes, setReviewerNotes] = useState("");
  const [pendingDecision, setPendingDecision] = useState<"APPROVED" | "REJECTED" | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const loadClaim = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<ClaimDetail>(`/claims/${id}`, { accessToken });
      setClaim(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load claim.");
    } finally {
      setLoading(false);
    }
  }, [id, accessToken]);

  useEffect(() => {
    void loadClaim();
  }, [loadClaim]);

  const handleWithdraw = async () => {
    if (!claim) return;
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<ClaimDetail>(`/claims/${claim.id}/withdraw`, {
        method: "PATCH",
        accessToken,
      });
      setClaim(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to withdraw claim.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleConfirmDecision = async () => {
    if (!claim || !pendingDecision) return;
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<ClaimDetail>(`/claims/${claim.id}/decision`, {
        method: "PATCH",
        accessToken,
        body: {
          decision: pendingDecision,
          reviewerNotes: reviewerNotes.trim() || null,
        },
      });
      setClaim(updated);
      setPendingDecision(null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to record decision.");
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <p className="ll-card-description" role="status">
          Loading claim details...
        </p>
      </Card>
    );
  }

  if (error && !claim) {
    return (
      <Card>
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
        <Link to="/claims/mine" className="ll-btn ll-btn--secondary ll-btn--sm">
          Back to My Claims
        </Link>
      </Card>
    );
  }

  if (!claim) return null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {error ? (
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
      ) : null}

      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <Badge tone={statusBadgeTone(claim.status)}>{claim.status}</Badge>
              <Badge tone="neutral">Claimant: {claim.claimantName}</Badge>
            </div>
            <CardTitle>Claim for: {claim.reportTitle}</CardTitle>
            <CardDescription>
              Found near {claim.reportLocation} · Submitted{" "}
              {new Date(claim.submittedAt).toLocaleString()}
            </CardDescription>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link to={`/reports/${claim.reportId}`} className="ll-btn ll-btn--secondary ll-btn--sm">
              View FOUND Report
            </Link>
            {claim.isClaimant && claim.status === "PENDING" ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={actionBusy}
                onClick={() => void handleWithdraw()}
              >
                Withdraw Claim
              </Button>
            ) : null}
          </div>
        </CardHeader>

        <ul className="ll-kv-list">
          <li className="ll-kv-row">
            <span>Ownership Explanation</span>
            <span>{claim.description}</span>
          </li>
          <li className="ll-kv-row">
            <span>Private Identifying Details</span>
            <span className="ll-mono">{claim.identifyingDetails}</span>
          </li>
          {claim.linkedLostReportId && claim.linkedLostReportTitle ? (
            <li className="ll-kv-row">
              <span>Linked LOST Report</span>
              <Link to={`/reports/${claim.linkedLostReportId}`} className="ll-link">
                {claim.linkedLostReportTitle}
              </Link>
            </li>
          ) : null}
          {claim.reviewerNotes ? (
            <li className="ll-kv-row">
              <span>Reviewer Notes</span>
              <span>{claim.reviewerNotes}</span>
            </li>
          ) : null}
          {claim.status === "APPROVED" ? (
            <li className="ll-kv-row">
              <span>Handover &amp; Return</span>
              <span style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <Badge tone={claim.handoverStatus === "RESOLVED" ? "ok" : "warn"}>
                  {claim.handoverStatus === "RESOLVED"
                    ? "Returned & Confirmed"
                    : "Claim Approved — Awaiting Physical Handover"}
                </Badge>
                {claim.handoverId ? (
                  <Link to={`/handovers/${claim.handoverId}`} className="ll-btn ll-btn--primary ll-btn--sm">
                    Manage Handover
                  </Link>
                ) : null}
              </span>
            </li>
          ) : null}
        </ul>
      </Card>

      {claim.attachments.length > 0 ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Private Evidence Attachments ({claim.attachments.length})</CardTitle>
              <CardDescription>
                Authorized access only for claimant and FOUND report owner.
              </CardDescription>
            </div>
          </CardHeader>
          <div className="ll-gallery-grid">
            {claim.attachments.map((att, idx) => (
              <PrivateEvidenceImage
                key={att.id}
                url={att.url}
                alt={`Claim evidence ${idx + 1}`}
                accessToken={accessToken}
              />
            ))}
          </div>
        </Card>
      ) : null}

      {claim.canReview ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Review Ownership Decision</CardTitle>
              <CardDescription>
                Approving this claim will close the FOUND report and automatically reject any other
                pending claims for this item.
              </CardDescription>
            </div>
          </CardHeader>

          <div className="ll-field">
            <label htmlFor="reviewer-notes" className="ll-field-label">
              Private Reviewer Notes (optional)
            </label>
            <textarea
              id="reviewer-notes"
              className="ll-textarea"
              placeholder="Optional notes explaining your verification decision..."
              value={reviewerNotes}
              onChange={(e) => setReviewerNotes(e.target.value)}
            />
          </div>

          {pendingDecision ? (
            <div className="ll-alert ll-alert--ok" role="status">
              <p style={{ margin: "0 0 10px" }}>
                Confirm decision: <strong>{pendingDecision}</strong>?{" "}
                {pendingDecision === "APPROVED"
                  ? "This will close the FOUND report."
                  : "The FOUND report will remain OPEN."}
              </p>
              <div style={{ display: "flex", gap: 10 }}>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => void handleConfirmDecision()}
                >
                  {actionBusy ? "Submitting..." : `Confirm ${pendingDecision}`}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => setPendingDecision(null)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <Button
                variant="primary"
                disabled={actionBusy}
                onClick={() => setPendingDecision("APPROVED")}
              >
                Approve Claim
              </Button>
              <Button
                variant="navy"
                disabled={actionBusy}
                onClick={() => setPendingDecision("REJECTED")}
              >
                Reject Claim
              </Button>
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
