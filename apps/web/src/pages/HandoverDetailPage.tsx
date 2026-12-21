import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import type { HandoverItem, HandoverResolutionOutcome } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, resolveApiAssetUrl } from "../lib/api-client.js";

function statusTone(status: HandoverItem["status"]): "ok" | "warn" | "error" | "neutral" {
  switch (status) {
    case "RESOLVED":
      return "ok";
    case "PENDING_HANDOVER":
    case "CONFIRMED":
      return "warn";
    case "DISPUTED":
      return "error";
    case "CANCELLED":
      return "neutral";
  }
}

export function HandoverDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { accessToken, user } = useAuth();

  const [handover, setHandover] = useState<HandoverItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [confirmStep, setConfirmStep] = useState<"CONFIRM" | "CANCEL" | null>(null);
  const [handoverNotes, setHandoverNotes] = useState("");
  const [showDisputeForm, setShowDisputeForm] = useState(false);
  const [disputeReason, setDisputeReason] = useState("");

  const [modOutcome, setModOutcome] = useState<HandoverResolutionOutcome>("COMPLETED");
  const [modNotes, setModNotes] = useState("");

  const isStaff = user?.role === "MODERATOR" || user?.role === "ADMIN";

  const loadHandover = useCallback(async () => {
    if (!id || !accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<HandoverItem>(`/handovers/${id}`, { accessToken });
      setHandover(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load handover.");
    } finally {
      setLoading(false);
    }
  }, [id, accessToken]);

  useEffect(() => {
    void loadHandover();
  }, [loadHandover]);

  const handleConfirm = async () => {
    if (!id || !accessToken || !handover) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<HandoverItem>(`/handovers/${id}/confirm`, {
        method: "PATCH",
        accessToken,
        withCsrf: true,
        body: {
          role: handover.viewerRole === "CLAIMANT" ? "CLAIMANT" : "FINDER",
          handoverNotes: handoverNotes.trim() || null,
        },
      });
      setHandover(updated);
      setConfirmStep(null);
      setNotice(
        updated.status === "RESOLVED"
          ? "Both parties confirmed! Item is now marked Returned & Closed."
          : "Your confirmation was recorded. Waiting for the other party to confirm.",
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to confirm handover.");
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!id || !accessToken) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<HandoverItem>(`/handovers/${id}/cancel`, {
        method: "PATCH",
        accessToken,
        withCsrf: true,
      });
      setHandover(updated);
      setConfirmStep(null);
      setNotice("Handover cancelled. The report has been reopened.");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to cancel handover.");
    } finally {
      setBusy(false);
    }
  };

  const handleDispute = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !accessToken) return;
    if (disputeReason.trim().length < 5) {
      setError("Please describe the issue in at least 5 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<HandoverItem>(`/handovers/${id}/dispute`, {
        method: "PATCH",
        accessToken,
        withCsrf: true,
        body: { reason: disputeReason.trim() },
      });
      setHandover(updated);
      setShowDisputeForm(false);
      setNotice("Dispute submitted. A moderator will review this handover.");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to submit dispute.");
    } finally {
      setBusy(false);
    }
  };

  const handleModeratorResolve = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !accessToken) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<HandoverItem>(`/handovers/${id}/resolve`, {
        method: "PATCH",
        accessToken,
        withCsrf: true,
        body: {
          outcome: modOutcome,
          resolutionNotes: modNotes.trim() || null,
        },
      });
      setHandover(updated);
      setNotice(`Disputed handover resolved as ${modOutcome}.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to resolve dispute.");
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <p className="ll-card-description" role="status">
          Loading handover details...
        </p>
      </Card>
    );
  }

  if (error && !handover) {
    return (
      <Card>
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
        <div style={{ marginTop: 12 }}>
          <Link to="/handovers" className="ll-btn ll-btn--secondary ll-btn--sm">
            Back to Handovers
          </Link>
        </div>
      </Card>
    );
  }

  if (!handover) return null;

  const isActive = handover.status === "PENDING_HANDOVER" || handover.status === "CONFIRMED";
  const canConfirmFinder =
    isActive && handover.viewerRole === "FINDER" && handover.finderConfirmedAt === null;
  const canConfirmClaimant =
    isActive && handover.viewerRole === "CLAIMANT" && handover.claimantConfirmedAt === null;
  const canParticipantCancel =
    handover.status === "PENDING_HANDOVER" &&
    (handover.viewerRole === "FINDER" || handover.viewerRole === "CLAIMANT");
  const canParticipantDispute =
    isActive && (handover.viewerRole === "FINDER" || handover.viewerRole === "CLAIMANT");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <Card>
        <CardHeader>
          <div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <Badge tone={statusTone(handover.status)}>{handover.status}</Badge>
              <Badge tone="neutral">Your Role: {handover.viewerRole}</Badge>
            </div>
            <div style={{ marginTop: 8 }}>
              <CardTitle>{handover.reportTitle}</CardTitle>
            </div>
            <CardDescription>
              {handover.reportLocationDescription} · Incident Date: {handover.reportIncidentDate}
            </CardDescription>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link to={`/reports/${handover.reportId}`} className="ll-btn ll-btn--secondary ll-btn--sm">
              View Report
            </Link>
            <Link to={`/claims/${handover.claimId}`} className="ll-btn ll-btn--secondary ll-btn--sm">
              View Claim
            </Link>
          </div>
        </CardHeader>

        {error ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {error}
          </div>
        ) : null}

        {notice ? (
          <div className="ll-alert ll-alert--ok" role="status">
            {notice}
          </div>
        ) : null}

        {handover.reportImageUrl ? (
          <img
            src={resolveApiAssetUrl(handover.reportImageUrl)}
            alt={handover.reportTitle}
            className="ll-gallery-img"
            style={{ maxWidth: 320, marginBottom: 16 }}
          />
        ) : null}

        <div className="ll-step-tracker" aria-label="Handover progress" style={{ marginBottom: 16 }}>
          <div className="ll-step-node ll-step-node--done">
            <strong>1. Claim Approved</strong>
            <span>Handover initiated</span>
          </div>
          <div
            className={`ll-step-node ${
              handover.finderConfirmedAt
                ? "ll-step-node--done"
                : handover.status === "PENDING_HANDOVER" || handover.status === "CONFIRMED"
                  ? "ll-step-node--active"
                  : ""
            }`.trim()}
          >
            <strong>2. Finder Confirmed</strong>
            <span>{handover.finderConfirmedAt ? "Recorded" : "Pending"}</span>
          </div>
          <div
            className={`ll-step-node ${
              handover.claimantConfirmedAt
                ? "ll-step-node--done"
                : handover.status === "PENDING_HANDOVER" || handover.status === "CONFIRMED"
                  ? "ll-step-node--active"
                  : ""
            }`.trim()}
          >
            <strong>3. Claimant Confirmed</strong>
            <span>{handover.claimantConfirmedAt ? "Recorded" : "Pending"}</span>
          </div>
          <div
            className={`ll-step-node ${
              handover.status === "RESOLVED"
                ? "ll-step-node--done"
                : handover.status === "DISPUTED"
                  ? "ll-step-node--active"
                  : ""
            }`.trim()}
          >
            <strong>4. Outcome</strong>
            <span>
              {handover.status === "RESOLVED"
                ? "Returned & Closed"
                : handover.status === "DISPUTED"
                  ? "Disputed"
                  : handover.status === "CANCELLED"
                    ? "Cancelled"
                    : "In Progress"}
            </span>
          </div>
        </div>

        <ul className="ll-kv-list">
          <li className="ll-kv-row">
            <span>Finder</span>
            <span>
              {handover.finderName} —{" "}
              {handover.finderConfirmedAt
                ? `Confirmed handover (${new Date(handover.finderConfirmedAt).toLocaleString()})`
                : "Awaiting confirmation"}
            </span>
          </li>
          <li className="ll-kv-row">
            <span>Claimant</span>
            <span>
              {handover.claimantName} —{" "}
              {handover.claimantConfirmedAt
                ? `Confirmed receipt (${new Date(handover.claimantConfirmedAt).toLocaleString()})`
                : "Awaiting confirmation"}
            </span>
          </li>
          <li className="ll-kv-row">
            <span>Report Status</span>
            <span>
              {handover.reportStatus === "PENDING_RETURN"
                ? "Awaiting Handover"
                : handover.reportStatus === "CLOSED" && handover.status === "RESOLVED"
                  ? "Returned & Confirmed (Closed)"
                  : handover.reportStatus}
            </span>
          </li>
          {handover.handoverNotes ? (
            <li className="ll-kv-row">
              <span>Handover Notes</span>
              <span>{handover.handoverNotes}</span>
            </li>
          ) : null}
          {handover.disputeReason ? (
            <li className="ll-kv-row">
              <span>Dispute Reason</span>
              <span>{handover.disputeReason}</span>
            </li>
          ) : null}
          {handover.resolvedAt ? (
            <li className="ll-kv-row">
              <span>Resolved At</span>
              <span>{new Date(handover.resolvedAt).toLocaleString()}</span>
            </li>
          ) : null}
        </ul>
      </Card>

      {(canConfirmFinder || canConfirmClaimant || canParticipantCancel || canParticipantDispute) ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Handover Actions</CardTitle>
              <CardDescription>
                Confirm only after the physical handover takes place, or report an issue if
                something went wrong.
              </CardDescription>
            </div>
          </CardHeader>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {canConfirmFinder ? (
              <Button
                type="button"
                variant="primary"
                disabled={busy}
                onClick={() => setConfirmStep("CONFIRM")}
              >
                Confirm Item Handed Over
              </Button>
            ) : null}

            {canConfirmClaimant ? (
              <Button
                type="button"
                variant="primary"
                disabled={busy}
                onClick={() => setConfirmStep("CONFIRM")}
              >
                Confirm Item Received
              </Button>
            ) : null}

            {canParticipantDispute ? (
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => setShowDisputeForm((prev) => !prev)}
              >
                Report a Handover Problem
              </Button>
            ) : null}

            {canParticipantCancel ? (
              <Button
                type="button"
                variant="navy"
                disabled={busy}
                onClick={() => setConfirmStep("CANCEL")}
              >
                Cancel Handover
              </Button>
            ) : null}
          </div>

          {confirmStep === "CONFIRM" ? (
            <div
              style={{
                marginTop: 16,
                padding: 16,
                borderRadius: 8,
                border: "1px solid var(--ll-border-default)",
                background: "var(--ll-bg-subtle)",
              }}
            >
              <p style={{ margin: "0 0 10px", fontWeight: 600 }}>
                {handover.viewerRole === "FINDER"
                  ? "Confirm that you have physically handed this item to the claimant?"
                  : "Confirm that you have physically received this item from the finder?"}
              </p>
              <div className="ll-field" style={{ marginBottom: 12 }}>
                <label htmlFor="handover-notes" className="ll-field-label">
                  Handover Notes (optional)
                </label>
                <input
                  id="handover-notes"
                  className="ll-input"
                  value={handoverNotes}
                  onChange={(e) => setHandoverNotes(e.target.value)}
                  placeholder="e.g., Met at campus security desk"
                />
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleConfirm()}>
                  {busy ? "Submitting..." : "Yes, Confirm"}
                </Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirmStep(null)}>
                  Back
                </Button>
              </div>
            </div>
          ) : null}

          {confirmStep === "CANCEL" ? (
            <div
              style={{
                marginTop: 16,
                padding: 16,
                borderRadius: 8,
                border: "1px solid var(--ll-border-default)",
                background: "var(--ll-bg-subtle)",
              }}
            >
              <p style={{ margin: "0 0 12px", fontWeight: 600 }}>
                Cancel this handover? The FOUND report will reopen for future claims.
              </p>
              <div style={{ display: "flex", gap: 8 }}>
                <Button type="button" variant="navy" disabled={busy} onClick={() => void handleCancel()}>
                  {busy ? "Cancelling..." : "Confirm Cancel Handover"}
                </Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirmStep(null)}>
                  Back
                </Button>
              </div>
            </div>
          ) : null}

          {showDisputeForm ? (
            <form onSubmit={(e) => void handleDispute(e)} className="ll-form" style={{ marginTop: 16 }}>
              <div className="ll-field">
                <label htmlFor="dispute-reason" className="ll-field-label">
                  Describe the Handover Problem
                </label>
                <textarea
                  id="dispute-reason"
                  className="ll-textarea"
                  rows={3}
                  value={disputeReason}
                  onChange={(e) => setDisputeReason(e.target.value)}
                  placeholder="Explain why the handover could not be completed..."
                  required
                />
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <Button type="submit" variant="navy" disabled={busy}>
                  {busy ? "Submitting..." : "Submit Dispute"}
                </Button>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setShowDisputeForm(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : null}
        </Card>
      ) : null}

      {isStaff && handover.status === "DISPUTED" ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Moderator Dispute Resolution</CardTitle>
              <CardDescription>
                Internal resolution notes are restricted to moderators and administrators.
              </CardDescription>
            </div>
          </CardHeader>
          <form onSubmit={(e) => void handleModeratorResolve(e)} className="ll-form">
            <div className="ll-field">
              <label htmlFor="mod-outcome" className="ll-field-label">
                Resolution Outcome
              </label>
              <select
                id="mod-outcome"
                className="ll-select"
                value={modOutcome}
                onChange={(e) => setModOutcome(e.target.value as HandoverResolutionOutcome)}
              >
                <option value="COMPLETED">COMPLETED — Mark Item Returned &amp; Closed</option>
                <option value="CANCELLED">CANCELLED — Cancel Handover &amp; Reopen Report</option>
              </select>
            </div>
            <div className="ll-field">
              <label htmlFor="mod-notes" className="ll-field-label">
                Internal Moderator Notes (not visible to users)
              </label>
              <textarea
                id="mod-notes"
                className="ll-textarea"
                rows={3}
                value={modNotes}
                onChange={(e) => setModNotes(e.target.value)}
                placeholder="Record verification reasoning..."
              />
            </div>
            <div>
              <Button type="submit" variant="primary" disabled={busy}>
                {busy ? "Resolving..." : "Resolve Disputed Handover"}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
