import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  REPORT_CATEGORIES,
  type MatchItem,
  type OwnerItemReport,
  type PublicItemReport,
  type ReportCategory,
  type ReportImageInfo,
} from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, apiUpload, resolveApiAssetUrl } from "../lib/api-client.js";

const CATEGORY_LABELS = new Map(REPORT_CATEGORIES.map((c) => [c.value, c.label]));

function isOwnerReport(r: PublicItemReport | OwnerItemReport): r is OwnerItemReport {
  return Boolean(r.isOwner);
}

export function ReportDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { accessToken, isInitializing } = useAuth();
  const navigate = useNavigate();

  const [report, setReport] = useState<PublicItemReport | OwnerItemReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editCategory, setEditCategory] = useState<ReportCategory>("OTHER");
  const [editLocation, setEditLocation] = useState("");
  const [editBrand, setEditBrand] = useState("");
  const [editColor, setEditColor] = useState("");
  const [editIdentifiers, setEditIdentifiers] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [matches, setMatches] = useState<MatchItem[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(false);

  const [flagOpen, setFlagOpen] = useState(false);
  const [flagReason, setFlagReason] = useState("");
  const [flagBusy, setFlagBusy] = useState(false);
  const [flagError, setFlagError] = useState<string | null>(null);
  const [flagSuccess, setFlagSuccess] = useState<string | null>(null);
  const [matchesError, setMatchesError] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);

  const fetchReport = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<PublicItemReport | OwnerItemReport>(`/reports/${id}`, {
        accessToken,
      });
      setReport(data);
      setEditTitle(data.title);
      setEditDescription(data.description);
      setEditCategory(data.category);
      setEditLocation(data.locationDescription);
      setEditBrand(data.itemBrand ?? "");
      setEditColor(data.itemColor ?? "");
      if (isOwnerReport(data)) {
        setEditIdentifiers(data.itemIdentifiers ?? "");
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load report.");
    } finally {
      setLoading(false);
    }
  }, [id, accessToken]);

  useEffect(() => {
    if (!isInitializing) {
      void fetchReport();
    }
  }, [isInitializing, fetchReport]);

  const fetchMatches = useCallback(async () => {
    if (!id || !accessToken || !report?.isOwner || report.status !== "OPEN") {
      return;
    }
    setMatchesLoading(true);
    setMatchesError(null);
    try {
      const data = await apiRequest<MatchItem[]>(
        `/reports/${id}/matches?includeDismissed=${showDismissed ? "true" : "false"}`,
        { accessToken },
      );
      setMatches(Array.isArray(data) ? data : []);
    } catch (err) {
      setMatchesError(err instanceof ApiClientError ? err.message : "Failed to load AI matches.");
    } finally {
      setMatchesLoading(false);
    }
  }, [id, accessToken, report?.isOwner, report?.status, showDismissed]);

  useEffect(() => {
    void fetchMatches();
  }, [fetchMatches]);

  const handleRefreshMatches = async () => {
    if (!id || !accessToken) return;
    setMatchesLoading(true);
    setMatchesError(null);
    try {
      const res = await apiRequest<{ matches: MatchItem[] }>(`/reports/${id}/matches/refresh`, {
        method: "POST",
        accessToken,
      });
      setMatches(res.matches);
    } catch (err) {
      setMatchesError(
        err instanceof ApiClientError ? err.message : "AI matching is currently unavailable.",
      );
    } finally {
      setMatchesLoading(false);
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!report) return;
    setActionBusy(true);
    setError(null);
    try {
      const updated = await apiRequest<OwnerItemReport>(`/reports/${report.id}`, {
        method: "PATCH",
        accessToken,
        body: {
          title: editTitle.trim(),
          description: editDescription.trim(),
          category: editCategory,
          locationDescription: editLocation.trim(),
          itemBrand: editBrand.trim() || null,
          itemColor: editColor.trim() || null,
          itemIdentifiers: editIdentifiers.trim() || null,
        },
      });
      setReport(updated);
      setEditing(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update report.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!report) return;
    setActionBusy(true);
    setError(null);
    try {
      const nextStatus = report.status === "OPEN" ? "CLOSED" : "OPEN";
      const updated = await apiRequest<OwnerItemReport>(`/reports/${report.id}/status`, {
        method: "PATCH",
        accessToken,
        body: { status: nextStatus },
      });
      setReport(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update status.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!report) return;
    setActionBusy(true);
    try {
      await apiRequest(`/reports/${report.id}`, {
        method: "DELETE",
        accessToken,
      });
      navigate("/reports/mine");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete report.");
      setActionBusy(false);
    }
  };

  const handleUploadImages = async (e: ChangeEvent<HTMLInputElement>) => {
    if (!report) return;
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;

    setActionBusy(true);
    setError(null);
    try {
      const formData = new FormData();
      for (const file of files) {
        formData.append("images", file);
      }
      await apiUpload<ReportImageInfo[]>(`/reports/${report.id}/images`, formData, accessToken);
      await fetchReport();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Image upload failed.");
    } finally {
      setActionBusy(false);
      e.target.value = "";
    }
  };

  const handleRemoveImage = async (imageId: string) => {
    if (!report) return;
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest(`/reports/${report.id}/images/${imageId}`, {
        method: "DELETE",
        accessToken,
      });
      await fetchReport();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to remove image.");
    } finally {
      setActionBusy(false);
    }
  };

  if (loading) {
    return (
      <Card className="ll-card--expressive">
        <p className="ll-card-description" role="status">
          Loading report details...
        </p>
      </Card>
    );
  }

  if (error && !report) {
    return (
      <Card className="ll-card--expressive">
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
        <div>
          <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
            Back to Reports Explorer
          </Link>
        </div>
      </Card>
    );
  }

  if (!report) return null;

  const ownerView = isOwnerReport(report);
  const categoryLabel = CATEGORY_LABELS.get(report.category) ?? report.category;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <Link to="/reports" className="ll-link" style={{ fontSize: 13.5 }}>
          ← Back to Reports Explorer
        </Link>
      </div>

      {error ? (
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
      ) : null}

      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <div style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <span
                className={`ll-badge ${
                  report.reportType === "LOST" ? "ll-badge--lost" : "ll-badge--found"
                }`}
              >
                {report.reportType}
              </span>
              <Badge
                tone={
                  report.status === "OPEN"
                    ? "ok"
                    : report.status === "PENDING_RETURN"
                      ? "warn"
                      : "neutral"
                }
              >
                {report.status === "PENDING_RETURN" ? "Awaiting Handover" : report.status}
              </Badge>
              <Badge tone="neutral">{categoryLabel}</Badge>
            </div>
            <CardTitle>{report.title}</CardTitle>
            <CardDescription>
              {report.locationDescription} · Incident on {report.incidentDate}
            </CardDescription>
          </div>

          {ownerView ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {report.reportType === "FOUND" ? (
                <Link to="/claims/received" className="ll-btn ll-btn--primary ll-btn--sm">
                  Review Claims
                </Link>
              ) : null}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEditing((prev) => !prev)}
                disabled={actionBusy}
              >
                {editing ? "Cancel Edit" : "Edit Report"}
              </Button>
              {report.status !== "PENDING_RETURN" ? (
                <Button
                  variant="navy"
                  size="sm"
                  onClick={() => void handleToggleStatus()}
                  disabled={actionBusy}
                >
                  {report.status === "OPEN" ? "Close Report" : "Reopen Report"}
                </Button>
              ) : null}
              {!confirmDelete ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmDelete(true)}
                  disabled={actionBusy}
                >
                  Delete
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleDelete()}
                  disabled={actionBusy}
                >
                  Confirm Delete
                </Button>
              )}
            </div>
          ) : report.reportType === "FOUND" && report.status === "OPEN" ? (
            <Link to={`/reports/${report.id}/claim`} className="ll-btn ll-btn--primary ll-btn--sm">
              Claim This Item
            </Link>
          ) : null}
        </CardHeader>

        {editing && ownerView ? (
          <form className="ll-form" onSubmit={(e) => void handleSaveEdit(e)}>
            <Input
              label="Title"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              required
            />
            <div className="ll-field">
              <label htmlFor="edit-cat" className="ll-field-label">
                Category
              </label>
              <select
                id="edit-cat"
                className="ll-select"
                value={editCategory}
                onChange={(e) => setEditCategory(e.target.value as ReportCategory)}
              >
                {REPORT_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="ll-field">
              <label htmlFor="edit-desc" className="ll-field-label">
                Description
              </label>
              <textarea
                id="edit-desc"
                className="ll-textarea"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                required
              />
            </div>
            <Input
              label="Approximate Location"
              value={editLocation}
              onChange={(e) => setEditLocation(e.target.value)}
              required
            />
            <div className="ll-grid">
              <div className="ll-col-7">
                <Input
                  label="Brand"
                  value={editBrand}
                  onChange={(e) => setEditBrand(e.target.value)}
                />
              </div>
              <div className="ll-col-5">
                <Input
                  label="Color"
                  value={editColor}
                  onChange={(e) => setEditColor(e.target.value)}
                />
              </div>
            </div>
            <Input
              label="Private Identifying Details"
              value={editIdentifiers}
              onChange={(e) => setEditIdentifiers(e.target.value)}
            />
            <Button type="submit" variant="primary" disabled={actionBusy}>
              {actionBusy ? "Saving..." : "Save Changes"}
            </Button>
          </form>
        ) : (
          <>
            <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{report.description}</p>

            <ul className="ll-kv-list">
              {report.itemBrand ? (
                <li className="ll-kv-row">
                  <span>Brand</span>
                  <span>{report.itemBrand}</span>
                </li>
              ) : null}
              {report.itemColor ? (
                <li className="ll-kv-row">
                  <span>Color</span>
                  <span>{report.itemColor}</span>
                </li>
              ) : null}
              <li className="ll-kv-row">
                <span>Approximate Location</span>
                <span>{report.locationDescription}</span>
              </li>
              <li className="ll-kv-row">
                <span>Incident Date</span>
                <span className="ll-mono">{report.incidentDate}</span>
              </li>
              {ownerView && report.itemIdentifiers ? (
                <li className="ll-kv-row">
                  <span>Private Identifiers (Owner Only)</span>
                  <span className="ll-mono">{report.itemIdentifiers}</span>
                </li>
              ) : null}
            </ul>
          </>
        )}
      </Card>

      <Card className="ll-card--expressive">
        <CardHeader>
          <div>
            <CardTitle>Item Photographs ({report.images.length})</CardTitle>
            <CardDescription>
              {report.images.length === 0
                ? "No photographs attached to this report."
                : "Uploaded item images."}
            </CardDescription>
          </div>
          {ownerView ? (
            <label className="ll-btn ll-btn--secondary ll-btn--sm" style={{ cursor: "pointer" }}>
              Add Photos
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={(e) => void handleUploadImages(e)}
                style={{ display: "none" }}
              />
            </label>
          ) : null}
        </CardHeader>

        {report.images.length > 0 ? (
          <div className="ll-gallery-grid">
            {report.images.map((img) => (
              <div key={img.id} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <img
                  src={resolveApiAssetUrl(img.url)}
                  alt={report.title}
                  className="ll-gallery-img"
                />
                {ownerView ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleRemoveImage(img.id)}
                    disabled={actionBusy}
                  >
                    Remove Image
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      {accessToken && !ownerView && report.status !== "CLOSED" ? (
        <Card className="ll-card--expressive">
          <CardHeader>
            <div>
              <CardTitle>Report a Concern</CardTitle>
              <CardDescription>
                Flag this listing for moderator review if it contains spam, abuse, or suspicious
                details.
              </CardDescription>
            </div>
            {!flagOpen && !flagSuccess ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setFlagError(null);
                  setFlagOpen(true);
                }}
              >
                Flag Report
              </Button>
            ) : null}
          </CardHeader>

          {flagSuccess ? (
            <div className="ll-alert ll-alert--success" role="status">
              {flagSuccess}
            </div>
          ) : null}

          {flagError ? (
            <div className="ll-alert ll-alert--error" role="alert">
              {flagError}
            </div>
          ) : null}

          {flagOpen ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!id) return;
                const trimmed = flagReason.trim();
                if (trimmed.length < 5) {
                  setFlagError("Please provide at least 5 characters explaining the concern.");
                  return;
                }
                setFlagBusy(true);
                setFlagError(null);
                void apiRequest<{ id: string }>(`/reports/${id}/flag`, {
                  method: "POST",
                  accessToken,
                  withCsrf: true,
                  body: { reason: trimmed },
                })
                  .then(() => {
                    setFlagSuccess("Report flagged for moderator review.");
                    setFlagOpen(false);
                    setFlagReason("");
                  })
                  .catch((err) => {
                    setFlagError(
                      err instanceof ApiClientError ? err.message : "Could not flag report."
                    );
                  })
                  .finally(() => setFlagBusy(false));
              }}
              style={{ display: "grid", gap: 12 }}
            >
              <Input
                label="Reason for flagging"
                value={flagReason}
                onChange={(e) => setFlagReason(e.target.value)}
                placeholder="Describe why moderators should review this report..."
                required
                minLength={5}
                maxLength={1000}
              />
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setFlagOpen(false);
                    setFlagError(null);
                  }}
                  disabled={flagBusy}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="navy" size="sm" disabled={flagBusy}>
                  {flagBusy ? "Submitting..." : "Submit Flag"}
                </Button>
              </div>
            </form>
          ) : null}
        </Card>
      ) : null}

      {ownerView && report.status === "OPEN" ? (
        <Card className="ll-card--expressive">
          <CardHeader>
            <div>
              <CardTitle>Potential AI Matches ({matches.length})</CardTitle>
              <CardDescription>
                Ranked by hybrid text, visual, attribute, and spatiotemporal similarity.
              </CardDescription>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setShowDismissed((prev) => !prev)}
                disabled={matchesLoading}
              >
                {showDismissed ? "Hide Dismissed" : "Show Dismissed"}
              </Button>
              <Button
                variant="navy"
                size="sm"
                onClick={() => void handleRefreshMatches()}
                disabled={matchesLoading}
              >
                {matchesLoading ? "Processing..." : "Refresh Matches"}
              </Button>
            </div>
          </CardHeader>

          {matchesError ? (
            <div className="ll-alert ll-alert--error" role="alert">
              {matchesError}
            </div>
          ) : matchesLoading ? (
            <p className="ll-card-description" role="status">
              Checking AI match candidates...
            </p>
          ) : matches.length === 0 ? (
            <p className="ll-card-description">
              No potential matches found yet. Matching runs automatically in the background or via
              Refresh Matches.
            </p>
          ) : (
            <ul className="ll-kv-list">
              {matches.map((m) => {
                const other = m.perspective === "LOST_OWNER" ? m.foundReport : m.lostReport;
                return (
                  <li key={m.id} className="ll-kv-row">
                    <div>
                      <Link to={`/matches/${m.id}`} className="ll-link">
                        {other.title}
                      </Link>
                      <div style={{ fontSize: 12, color: "var(--ll-text-muted)" }}>
                        {other.locationDescription} · {other.incidentDate}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                      <Badge tone="ok">{Math.round(m.relevanceScore * 100)}% Match</Badge>
                      <Badge tone="neutral">{m.status}</Badge>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      ) : null}
    </div>
  );
}
