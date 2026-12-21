import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  REPORT_CATEGORIES,
  type AdminAnalyticsOverview,
  type AdminAuditLogItem,
  type AdminModerationReportItem,
  type AdminUserSummary,
  type AlertSeverity,
  type DetectionWorkerStatus,
  type ModerationCaseItem,
  type ModerationCaseStatus,
  type ModerationStatus,
  type SuspiciousActivityAlertItem,
  type SuspiciousAlertStatus,
} from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, resolveApiAssetUrl } from "../lib/api-client.js";

type AdminTab = "overview" | "queue" | "reports" | "users" | "alerts" | "audit";

const TABS: Array<{ id: AdminTab; label: string }> = [
  { id: "overview", label: "Overview & Analytics" },
  { id: "queue", label: "Moderation Queue" },
  { id: "reports", label: "Reports" },
  { id: "users", label: "Users" },
  { id: "alerts", label: "Suspicious Activity" },
  { id: "audit", label: "Audit History" },
];

function severityTone(sev: AlertSeverity): "ok" | "warn" | "error" | "neutral" {
  if (sev === "CRITICAL" || sev === "HIGH") return "error";
  if (sev === "MEDIUM") return "warn";
  return "neutral";
}

function modStatusTone(status: ModerationStatus): "ok" | "warn" | "error" | "neutral" {
  if (status === "APPROVED") return "ok";
  if (status === "PENDING_REVIEW" || status === "HIDDEN") return "warn";
  return "error";
}

export function AdminConsolePage() {
  const { tab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();
  const { user, accessToken } = useAuth();
  const isAdmin = user?.role === "ADMIN";

  const activeTab: AdminTab =
    TABS.some((t) => t.id === tab) ? (tab as AdminTab) : "overview";

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Analytics state
  const [analytics, setAnalytics] = useState<AdminAnalyticsOverview | null>(null);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  // Moderation queue state
  const [queueItems, setQueueItems] = useState<ModerationCaseItem[]>([]);
  const [queueStatus, setQueueStatus] = useState<ModerationCaseStatus | "">("OPEN");
  const [queuePage, setQueuePage] = useState(1);
  const [queueTotalPages, setQueueTotalPages] = useState(1);

  // Reports management state
  const [reports, setReports] = useState<AdminModerationReportItem[]>([]);
  const [repQuery, setRepQuery] = useState("");
  const [repModStatus, setRepModStatus] = useState<ModerationStatus | "">("");
  const [repCategory, setRepCategory] = useState("");
  const [repPage, setRepPage] = useState(1);
  const [repTotalPages, setRepTotalPages] = useState(1);
  const [selectedReport, setSelectedReport] = useState<{
    report: AdminModerationReportItem;
    moderationHistory: Array<{
      id: string;
      actorEmail: string;
      action: string;
      reason: string;
      createdAt: string;
    }>;
  } | null>(null);

  // Users management state
  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [userQuery, setUserQuery] = useState("");
  const [userPage, setUserPage] = useState(1);
  const [userTotalPages, setUserTotalPages] = useState(1);

  // Alerts state
  const [alerts, setAlerts] = useState<SuspiciousActivityAlertItem[]>([]);
  const [alertStatus, setAlertStatus] = useState<SuspiciousAlertStatus | "">("OPEN");
  const [alertSeverity, setAlertSeverity] = useState<AlertSeverity | "">("");
  const [alertPage, setAlertPage] = useState(1);
  const [alertTotalPages, setAlertTotalPages] = useState(1);
  const [workerStatus, setWorkerStatus] = useState<DetectionWorkerStatus | null>(null);

  // Audit logs state
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [auditTargetType, setAuditTargetType] = useState("");
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotalPages, setAuditTotalPages] = useState(1);

  // Reason/confirmation modal-inline dialog state
  const [pendingAction, setPendingAction] = useState<{
    title: string;
    description: string;
    submitLabel: string;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [actionReason, setActionReason] = useState("");

  const loadAnalytics = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (dateFrom) params.set("from", dateFrom);
      if (dateTo) params.set("to", dateTo);
      const data = await apiRequest<AdminAnalyticsOverview>(
        `/admin/analytics${params.toString() ? `?${params.toString()}` : ""}`,
        { accessToken },
      );
      setAnalytics(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load analytics.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, dateFrom, dateTo]);

  const loadQueue = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(queuePage), limit: "15" });
      if (queueStatus) params.set("status", queueStatus);
      const data = await apiRequest<{
        items: ModerationCaseItem[];
        pagination: { totalPages: number };
      }>(`/admin/moderation-queue?${params.toString()}`, { accessToken });
      setQueueItems(data.items);
      setQueueTotalPages(data.pagination.totalPages);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load moderation queue.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, queuePage, queueStatus]);

  const loadReports = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(repPage),
        limit: "15",
        includeDeleted: "true",
      });
      if (repQuery.trim()) params.set("q", repQuery.trim());
      if (repModStatus) params.set("moderationStatus", repModStatus);
      if (repCategory) params.set("category", repCategory);
      const data = await apiRequest<{
        items: AdminModerationReportItem[];
        pagination: { totalPages: number };
      }>(`/admin/reports?${params.toString()}`, { accessToken });
      setReports(data.items);
      setRepTotalPages(data.pagination.totalPages);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load reports.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, repPage, repQuery, repModStatus, repCategory]);

  const loadUsers = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(userPage), limit: "15" });
      if (userQuery.trim()) params.set("q", userQuery.trim());
      const data = await apiRequest<{
        items: AdminUserSummary[];
        pagination: { totalPages: number };
      }>(`/admin/users?${params.toString()}`, { accessToken });
      setUsers(data.items);
      setUserTotalPages(data.pagination.totalPages);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load users.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, userPage, userQuery]);

  const loadAlerts = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(alertPage), limit: "15" });
      if (alertStatus) params.set("status", alertStatus);
      if (alertSeverity) params.set("severity", alertSeverity);
      const [data, statusData] = await Promise.all([
        apiRequest<{
          items: SuspiciousActivityAlertItem[];
          pagination: { totalPages: number };
        }>(`/admin/suspicious-activity?${params.toString()}`, { accessToken }),
        apiRequest<DetectionWorkerStatus>("/admin/suspicious-activity/status", { accessToken }).catch(() => null),
      ]);
      setAlerts(data.items);
      setAlertTotalPages(data.pagination.totalPages);
      setWorkerStatus(statusData);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load alerts.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, alertPage, alertStatus, alertSeverity]);

  const loadAuditLogs = useCallback(async () => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(auditPage), limit: "20" });
      if (auditTargetType) params.set("targetType", auditTargetType);
      const data = await apiRequest<{
        items: AdminAuditLogItem[];
        pagination: { totalPages: number };
      }>(`/admin/audit-logs?${params.toString()}`, { accessToken });
      setAuditLogs(data.items);
      setAuditTotalPages(data.pagination.totalPages);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load audit logs.");
    } finally {
      setBusy(false);
    }
  }, [accessToken, auditPage, auditTargetType]);

  useEffect(() => {
    setFeedback(null);
    if (activeTab === "overview") void loadAnalytics();
    else if (activeTab === "queue") void loadQueue();
    else if (activeTab === "reports") void loadReports();
    else if (activeTab === "users") void loadUsers();
    else if (activeTab === "alerts") void loadAlerts();
    else if (activeTab === "audit") void loadAuditLogs();
  }, [activeTab, loadAnalytics, loadQueue, loadReports, loadUsers, loadAlerts, loadAuditLogs]);

  const handleConfirmPendingAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingAction || actionReason.trim().length < 3) {
      setError("Please enter a reason (minimum 3 characters).");
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await pendingAction.onConfirm(actionReason.trim());
      setPendingAction(null);
      setActionReason("");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const openReportDetail = async (reportId: string) => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      const data = await apiRequest<{
        report: AdminModerationReportItem;
        moderationHistory: Array<{
          id: string;
          actorEmail: string;
          action: string;
          reason: string;
          createdAt: string;
        }>;
      }>(`/admin/reports/${reportId}`, { accessToken });
      setSelectedReport(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to inspect report.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="ll-page-banner ll-page-banner--ai">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--ai" style={{ marginBottom: 8 }}>
              Trust &amp; Safety Operations
            </span>
            <CardTitle>Admin Trust, Moderation &amp; Analytics</CardTitle>
            <CardDescription>
              Signed in as {user?.fullName} ({user?.role}). All administrative mutations are logged
              to an append-only audit trail.
            </CardDescription>
          </div>
          <Badge tone={isAdmin ? "ok" : "warn"}>{user?.role}</Badge>
        </CardHeader>

        <div
          role="tablist"
          aria-label="Admin sections"
          className="ll-tab-bar"
          style={{ marginTop: 4 }}
        >
          {TABS.map((t) => (
            <Button
              key={t.id}
              type="button"
              size="sm"
              variant={activeTab === t.id ? "navy" : "secondary"}
              onClick={() => navigate(t.id === "overview" ? "/admin" : `/admin/${t.id}`)}
            >
              {t.label}
            </Button>
          ))}
        </div>
      </section>

      {error ? (
        <Card>
          <p className="ll-error-text" role="alert">
            {error}
          </p>
        </Card>
      ) : null}

      {feedback ? (
        <Card>
          <p style={{ color: "var(--ll-ok-text, #166534)", margin: 0 }} role="status">
            {feedback}
          </p>
        </Card>
      ) : null}

      {pendingAction ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>{pendingAction.title}</CardTitle>
              <CardDescription>{pendingAction.description}</CardDescription>
            </div>
          </CardHeader>
          <form onSubmit={(e) => void handleConfirmPendingAction(e)} style={{ display: "grid", gap: 12 }}>
            <Input
              label="Reason / Investigation Notes (required)"
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder="Provide a clear, auditable reason..."
              required
            />
            <div style={{ display: "flex", gap: 8 }}>
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                {busy ? "Submitting..." : pendingAction.submitLabel}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setPendingAction(null);
                  setActionReason("");
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {activeTab === "overview" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "end" }}>
              <Input
                label="From Date"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
              />
              <Input
                label="To Date"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
              />
              <Button type="button" size="sm" onClick={() => void loadAnalytics()} disabled={busy}>
                Apply Range
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  setDateFrom("");
                  setDateTo("");
                }}
              >
                Reset
              </Button>
              <span style={{ fontSize: 12, color: "var(--ll-muted)" }}>
                UTC half-open interval: [from 00:00Z, to+1d 00:00Z)
              </span>
            </div>
          </Card>

          {analytics ? (
            <>
              <div className="ll-kpi-grid">
                <div className="ll-kpi-card ll-kpi-card--coral">
                  <CardDescription>Registered Users (Period) / Active (Snapshot)</CardDescription>
                  <div className="ll-kpi-value">{analytics.users.totalRegistered}</div>
                  <div style={{ fontSize: 13, color: "var(--ll-text-secondary)" }}>
                    Active 7d: {analytics.users.activeLast7d} · Suspended: {analytics.users.suspendedCount}
                  </div>
                </div>
                <div className="ll-kpi-card ll-kpi-card--yellow">
                  <CardDescription>Public Reports (Lost / Found in Period)</CardDescription>
                  <div className="ll-kpi-value">
                    {analytics.reports.totalLost} / {analytics.reports.totalFound}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--ll-text-secondary)" }}>
                    Open: {analytics.reports.openCount} · Moderated: {analytics.reports.moderatedHiddenOrRemovedCount}
                  </div>
                </div>
                <div className="ll-kpi-card ll-kpi-card--mint">
                  <CardDescription>Claims &amp; Reunifications (by resolved_at)</CardDescription>
                  <div className="ll-kpi-value">
                    {analytics.reunifications.resolvedHandoversCount}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--ll-text-secondary)" }}>
                    Claims: {analytics.claims.totalSubmitted} (Approved: {analytics.claims.approvedCount})
                  </div>
                </div>
                <div className="ll-kpi-card ll-kpi-card--violet">
                  <CardDescription>Current Queue &amp; Alerts (Snapshot)</CardDescription>
                  <div className="ll-kpi-value">
                    {analytics.moderation.openCasesCount} / {analytics.alerts.openAlertsCount}
                  </div>
                  <div style={{ fontSize: 13, color: "var(--ll-text-secondary)" }}>
                    Critical Alerts: {analytics.alerts.bySeverity.CRITICAL} · High: {analytics.alerts.bySeverity.HIGH}
                  </div>
                </div>
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                  gap: 12,
                }}
              >
                <Card>
                  <CardHeader>
                    <CardTitle>Category Distribution</CardTitle>
                  </CardHeader>
                  {analytics.distributions.byCategory.length === 0 ? (
                    <p>No reports recorded in this range.</p>
                  ) : (
                    <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 6 }}>
                      {analytics.distributions.byCategory.map((c) => (
                        <li
                          key={c.category}
                          style={{ display: "flex", justifyContent: "space-between" }}
                        >
                          <span>{c.category}</span>
                          <strong>{c.count}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Matching &amp; Moderation Health</CardTitle>
                  </CardHeader>
                  <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 6 }}>
                    <li style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>Reports with AI matches</span>
                      <strong>{analytics.conversion.reportsWithMatchesCount}</strong>
                    </li>
                    <li style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>Matches converted to claims</span>
                      <strong>{analytics.conversion.matchesWithClaimsCount}</strong>
                    </li>
                    <li style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>Flagged reports</span>
                      <strong>{analytics.reports.flaggedCount}</strong>
                    </li>
                    <li style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>Avg case resolution time (hrs)</span>
                      <strong>{analytics.moderation.avgResolutionHours ?? "N/A"}</strong>
                    </li>
                  </ul>
                </Card>
              </div>
            </>
          ) : busy ? (
            <Card>
              <p>Loading analytics...</p>
            </Card>
          ) : null}
        </div>
      ) : null}

      {activeTab === "queue" ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Centralized Moderation Queue</CardTitle>
              <CardDescription>User flags and suspicious activity cases awaiting triage.</CardDescription>
            </div>
            <select
              aria-label="Filter queue status"
              value={queueStatus}
              onChange={(e) => {
                setQueueStatus(e.target.value as ModerationCaseStatus | "");
                setQueuePage(1);
              }}
              className="ll-input"
              style={{ width: "auto" }}
            >
              <option value="">All Statuses</option>
              <option value="OPEN">OPEN</option>
              <option value="IN_REVIEW">IN_REVIEW</option>
              <option value="RESOLVED">RESOLVED</option>
              <option value="DISMISSED">DISMISSED</option>
            </select>
          </CardHeader>

          {queueItems.length === 0 ? (
            <p>No moderation cases match this filter.</p>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {queueItems.map((mc) => (
                <div
                  key={mc.id}
                  style={{
                    border: "1px solid var(--ll-border, #e2e8f0)",
                    borderRadius: 8,
                    padding: 12,
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <Badge tone={severityTone(mc.priority)}>{mc.priority}</Badge>
                      <Badge tone="neutral">{mc.sourceType}</Badge>
                      <Badge tone={mc.status === "RESOLVED" ? "ok" : "warn"}>{mc.status}</Badge>
                    </div>
                    <span style={{ fontSize: 12, color: "var(--ll-muted)" }}>
                      {new Date(mc.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div>
                    <strong>{mc.reason}</strong>
                    {mc.targetReportTitle ? (
                      <div style={{ fontSize: 13 }}>Report: {mc.targetReportTitle}</div>
                    ) : null}
                    {mc.targetUserEmail ? (
                      <div style={{ fontSize: 13 }}>Account: {mc.targetUserEmail}</div>
                    ) : null}
                  </div>
                  {mc.status === "OPEN" || mc.status === "IN_REVIEW" ? (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {mc.status === "OPEN" ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setPendingAction({
                              title: "Start Moderation Review",
                              description: `Mark case ${mc.id} as IN_REVIEW.`,
                              submitLabel: "Mark In Review",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/moderation-queue/${mc.id}`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { status: "IN_REVIEW", notes: reason },
                                });
                                setFeedback("Moderation case marked IN_REVIEW.");
                                await loadQueue();
                              },
                            })
                          }
                        >
                          Start Review
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        onClick={() =>
                          setPendingAction({
                            title: "Resolve Moderation Case",
                            description: `Resolve case ${mc.id}.`,
                            submitLabel: "Resolve",
                            onConfirm: async (reason) => {
                              await apiRequest(`/admin/moderation-queue/${mc.id}`, {
                                method: "PATCH",
                                accessToken,
                                withCsrf: true,
                                body: { status: "RESOLVED", notes: reason },
                              });
                              setFeedback("Moderation case resolved.");
                              await loadQueue();
                            },
                          })
                        }
                      >
                        Resolve
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setPendingAction({
                            title: "Dismiss Moderation Case",
                            description: `Dismiss case ${mc.id}.`,
                            submitLabel: "Dismiss",
                            onConfirm: async (reason) => {
                              await apiRequest(`/admin/moderation-queue/${mc.id}`, {
                                method: "PATCH",
                                accessToken,
                                withCsrf: true,
                                body: { status: "DISMISSED", notes: reason },
                              });
                              setFeedback("Moderation case dismissed.");
                              await loadQueue();
                            },
                          })
                        }
                      >
                        Dismiss
                      </Button>
                    </div>
                  ) : mc.resolutionNotes ? (
                    <div style={{ fontSize: 13, color: "var(--ll-muted)" }}>
                      Resolution: {mc.resolutionNotes}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <Button
              size="sm"
              variant="secondary"
              disabled={queuePage <= 1}
              onClick={() => setQueuePage((p) => p - 1)}
            >
              Previous
            </Button>
            <span style={{ alignSelf: "center", fontSize: 13 }}>
              Page {queuePage} of {queueTotalPages}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={queuePage >= queueTotalPages}
              onClick={() => setQueuePage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </Card>
      ) : null}

      {activeTab === "reports" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <Card>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "end" }}>
              <Input
                label="Search Reports"
                value={repQuery}
                onChange={(e) => {
                  setRepQuery(e.target.value);
                  setRepPage(1);
                }}
                placeholder="Title, description, owner email..."
              />
              <select
                aria-label="Moderation status"
                value={repModStatus}
                onChange={(e) => {
                  setRepModStatus(e.target.value as ModerationStatus | "");
                  setRepPage(1);
                }}
                className="ll-input"
                style={{ width: "auto" }}
              >
                <option value="">All Moderation States</option>
                <option value="APPROVED">APPROVED</option>
                <option value="PENDING_REVIEW">PENDING_REVIEW</option>
                <option value="HIDDEN">HIDDEN</option>
                <option value="REJECTED">REJECTED</option>
                <option value="REMOVED">REMOVED</option>
              </select>
              <select
                aria-label="Category"
                value={repCategory}
                onChange={(e) => {
                  setRepCategory(e.target.value);
                  setRepPage(1);
                }}
                className="ll-input"
                style={{ width: "auto" }}
              >
                <option value="">All Categories</option>
                {REPORT_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <Button size="sm" onClick={() => void loadReports()} disabled={busy}>
                Search
              </Button>
            </div>
          </Card>

          {selectedReport ? (
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Inspecting: {selectedReport.report.title}</CardTitle>
                  <CardDescription>
                    Owner: {selectedReport.report.ownerName} ({selectedReport.report.ownerEmail}) ·
                    Moderation: {selectedReport.report.moderationStatus}
                  </CardDescription>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setSelectedReport(null)}>
                  Close Detail
                </Button>
              </CardHeader>
              <p>{selectedReport.report.description}</p>
              {selectedReport.report.images.length > 0 ? (
                <div className="ll-gallery-grid" style={{ marginBottom: 12 }}>
                  {selectedReport.report.images.map((img) => (
                    <img
                      key={img.id}
                      src={resolveApiAssetUrl(img.url)}
                      alt={selectedReport.report.title}
                      className="ll-gallery-img"
                    />
                  ))}
                </div>
              ) : null}
              <div style={{ fontSize: 13 }}>
                <strong>Moderation History ({selectedReport.moderationHistory.length})</strong>
                {selectedReport.moderationHistory.length === 0 ? (
                  <p>No prior moderation actions.</p>
                ) : (
                  <ul>
                    {selectedReport.moderationHistory.map((h) => (
                      <li key={h.id}>
                        <strong>{h.action}</strong> by {h.actorEmail} — {h.reason} (
                        {new Date(h.createdAt).toLocaleString()})
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          ) : null}

          <Card>
            {reports.length === 0 ? (
              <p>No reports match the selected filters.</p>
            ) : (
              <div style={{ display: "grid", gap: 12 }}>
                {reports.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      border: "1px solid var(--ll-border, #e2e8f0)",
                      borderRadius: 8,
                      padding: 12,
                      display: "grid",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <Badge tone={r.reportType === "LOST" ? "warn" : "ok"}>{r.reportType}</Badge>
                        <Badge tone={modStatusTone(r.moderationStatus)}>{r.moderationStatus}</Badge>
                        <Badge tone="neutral">{r.category}</Badge>
                        {r.openFlagsCount > 0 ? (
                          <Badge tone="error">{r.openFlagsCount} Open Flag(s)</Badge>
                        ) : null}
                      </div>
                      <span style={{ fontSize: 12, color: "var(--ll-muted)" }}>
                        {r.ownerEmail} · {r.incidentDate}
                      </span>
                    </div>
                    <div>
                      <strong>{r.title}</strong>
                      <div style={{ fontSize: 13, color: "var(--ll-muted)" }}>
                        {r.locationDescription}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <Button size="sm" variant="secondary" onClick={() => void openReportDetail(r.id)}>
                        Inspect
                      </Button>
                      {(r.moderationStatus === "APPROVED" || r.moderationStatus === "PENDING_REVIEW") && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setPendingAction({
                              title: "Hide Report",
                              description: `Hide "${r.title}" from public browsing and matching.`,
                              submitLabel: "Confirm Hide",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/reports/${r.id}/moderation`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { action: "HIDE", reason },
                                });
                                setFeedback(`Report "${r.title}" hidden.`);
                                await loadReports();
                              },
                            })
                          }
                        >
                          Hide
                        </Button>
                      )}
                      {(r.moderationStatus === "HIDDEN" ||
                        r.moderationStatus === "REJECTED" ||
                        r.moderationStatus === "REMOVED") && (
                        <Button
                          size="sm"
                          onClick={() =>
                            setPendingAction({
                              title: "Restore Report",
                              description: `Restore "${r.title}" to APPROVED public visibility.`,
                              submitLabel: "Confirm Restore",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/reports/${r.id}/moderation`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { action: "RESTORE", reason },
                                });
                                setFeedback(`Report "${r.title}" restored.`);
                                await loadReports();
                              },
                            })
                          }
                        >
                          Restore
                        </Button>
                      )}
                      {r.moderationStatus !== "REJECTED" && r.moderationStatus !== "REMOVED" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setPendingAction({
                              title: "Remove Report (Soft Delete)",
                              description: `Soft-delete and remove "${r.title}". Preserves audit & claim records.`,
                              submitLabel: "Confirm Remove",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/reports/${r.id}/moderation`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { action: "REMOVE", reason },
                                });
                                setFeedback(`Report "${r.title}" removed.`);
                                await loadReports();
                              },
                            })
                          }
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <Button
                size="sm"
                variant="secondary"
                disabled={repPage <= 1}
                onClick={() => setRepPage((p) => p - 1)}
              >
                Previous
              </Button>
              <span style={{ alignSelf: "center", fontSize: 13 }}>
                Page {repPage} of {repTotalPages}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={repPage >= repTotalPages}
                onClick={() => setRepPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </Card>
        </div>
      ) : null}

      {activeTab === "users" ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>User Management</CardTitle>
              <CardDescription>
                Inspect account activity and violation counts. Account suspension requires ADMIN role.
              </CardDescription>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <Input
                label="Search Users"
                value={userQuery}
                onChange={(e) => {
                  setUserQuery(e.target.value);
                  setUserPage(1);
                }}
                placeholder="Email or name..."
              />
            </div>
          </CardHeader>

          {users.length === 0 ? (
            <p>No users found.</p>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {users.map((u) => {
                const currentlySuspended =
                  u.isCurrentlySuspended ??
                  Boolean(
                    u.isSuspended &&
                      (!u.suspendedUntil || new Date(u.suspendedUntil).getTime() > Date.now()),
                  );
                const suspensionExpired = Boolean(
                  u.isSuspended && u.suspendedUntil && !currentlySuspended,
                );
                return (
                <div
                  key={u.id}
                  style={{
                    border: "1px solid var(--ll-border, #e2e8f0)",
                    borderRadius: 8,
                    padding: 12,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 10,
                  }}
                >
                  <div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <strong>{u.fullName}</strong>
                      <Badge tone="neutral">{u.role}</Badge>
                      {!u.isActive ? (
                        <Badge tone="error">DEACTIVATED</Badge>
                      ) : currentlySuspended ? (
                        <Badge tone="error">
                          {u.suspendedUntil ? "SUSPENDED (TEMP)" : "SUSPENDED (PERMANENT)"}
                        </Badge>
                      ) : suspensionExpired ? (
                        <Badge tone="ok">ACTIVE (SUSPENSION EXPIRED)</Badge>
                      ) : (
                        <Badge tone="ok">ACTIVE</Badge>
                      )}
                      {u.policyViolationCount > 0 ? (
                        <Badge tone="warn">{u.policyViolationCount} Violations</Badge>
                      ) : null}
                      {u.openAlertsCount > 0 ? (
                        <Badge tone="error">{u.openAlertsCount} Open Alert(s)</Badge>
                      ) : null}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--ll-muted)" }}>
                      {u.email} · Reports: {u.reportCount} · Claims: {u.claimCount}
                      {u.suspendedUntil
                        ? ` · ${suspensionExpired ? "Expired" : "Expires"}: ${new Date(u.suspendedUntil).toLocaleString()}`
                        : ""}
                    </div>
                    {u.suspensionReason ? (
                      <div style={{ fontSize: 12, color: "var(--ll-bad-text, #991b1b)" }}>
                        Suspension reason: {u.suspensionReason}
                      </div>
                    ) : null}
                  </div>
                  {isAdmin && u.role !== "ADMIN" && u.id !== user?.id ? (
                    <div style={{ display: "flex", gap: 8 }}>
                      {!currentlySuspended ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setPendingAction({
                              title: `Suspend ${u.email}`,
                              description: "Revokes active sessions and blocks sign-in until reinstated or expired.",
                              submitLabel: "Confirm Suspend",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/users/${u.id}/status`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { action: "SUSPEND", reason },
                                });
                                setFeedback(`Account ${u.email} suspended.`);
                                await loadUsers();
                              },
                            })
                          }
                        >
                          Suspend
                        </Button>
                      ) : null}
                      {u.isSuspended ? (
                        <Button
                          size="sm"
                          onClick={() =>
                            setPendingAction({
                              title: `Reinstate ${u.email}`,
                              description: "Clears suspension restriction (does not override independent deactivation).",
                              submitLabel: "Confirm Reinstate",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/users/${u.id}/status`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { action: "REINSTATE", reason },
                                });
                                setFeedback(`Account ${u.email} reinstated.`);
                                await loadUsers();
                              },
                            })
                          }
                        >
                          Reinstate
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                );
              })}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <Button
              size="sm"
              variant="secondary"
              disabled={userPage <= 1}
              onClick={() => setUserPage((p) => p - 1)}
            >
              Previous
            </Button>
            <span style={{ alignSelf: "center", fontSize: 13 }}>
              Page {userPage} of {userTotalPages}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={userPage >= userTotalPages}
              onClick={() => setUserPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </Card>
      ) : null}

      {activeTab === "alerts" ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Suspicious Activity Investigations</CardTitle>
              <CardDescription>
                Rule-based trust signals. Heuristic indicators never auto-suspend accounts.
              </CardDescription>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select
                aria-label="Alert status"
                value={alertStatus}
                onChange={(e) => {
                  setAlertStatus(e.target.value as SuspiciousAlertStatus | "");
                  setAlertPage(1);
                }}
                className="ll-input"
                style={{ width: "auto" }}
              >
                <option value="">All Statuses</option>
                <option value="OPEN">OPEN</option>
                <option value="UNDER_REVIEW">UNDER_REVIEW</option>
                <option value="RESOLVED">RESOLVED</option>
                <option value="DISMISSED">DISMISSED</option>
              </select>
              <select
                aria-label="Alert severity"
                value={alertSeverity}
                onChange={(e) => {
                  setAlertSeverity(e.target.value as AlertSeverity | "");
                  setAlertPage(1);
                }}
                className="ll-input"
                style={{ width: "auto" }}
              >
                <option value="">All Severities</option>
                <option value="CRITICAL">CRITICAL</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
              <Button
                size="sm"
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  try {
                    const res = await apiRequest<{ scannedRules: number; alertsCreated: number }>(
                      "/admin/suspicious-activity/scan",
                      { method: "POST", accessToken, withCsrf: true },
                    );
                    setFeedback(
                      `Scan complete: ${res.scannedRules} rules evaluated, ${res.alertsCreated} new alert(s) created.`,
                    );
                    await loadAlerts();
                  } catch (err) {
                    setError(err instanceof ApiClientError ? err.message : "Scan failed.");
                  } finally {
                    setBusy(false);
                  }
                }}
                disabled={busy}
              >
                Run Detection Scan
              </Button>
            </div>
          </CardHeader>

          {workerStatus ? (
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 12,
                padding: "8px 12px",
                marginBottom: 12,
                borderRadius: 6,
                background: "var(--ll-surface-alt, #f8fafc)",
                fontSize: 12,
                color: "var(--ll-muted)",
              }}
            >
              <span>
                Auto-Detection Worker:{" "}
                <strong>{workerStatus.workerRunning ? "Running" : "Idle / On-Demand"}</strong>
              </span>
              <span>Pending: {workerStatus.pendingJobs}</span>
              <span>Processing: {workerStatus.processingJobs}</span>
              <span>Completed: {workerStatus.completedJobs}</span>
              <span>Failed: {workerStatus.failedJobs}</span>
              <span>Retries: {workerStatus.totalRetries}</span>
              {workerStatus.lastSuccessAt ? (
                <span>Last Success: {new Date(workerStatus.lastSuccessAt).toLocaleString()}</span>
              ) : null}
            </div>
          ) : null}

          {alerts.length === 0 ? (
            <p>No suspicious activity alerts match this filter.</p>
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              {alerts.map((a) => (
                <div
                  key={a.id}
                  style={{
                    border: "1px solid var(--ll-border, #e2e8f0)",
                    borderRadius: 8,
                    padding: 12,
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <Badge tone={severityTone(a.severity)}>{a.severity}</Badge>
                      <Badge tone="neutral">{a.ruleCode}</Badge>
                      <Badge tone={a.status === "RESOLVED" ? "ok" : "warn"}>{a.status}</Badge>
                    </div>
                    <span style={{ fontSize: 12, color: "var(--ll-muted)" }}>
                      {new Date(a.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div>
                    <strong>{a.title}</strong>
                    <p style={{ margin: "4px 0", fontSize: 14 }}>{a.explanation}</p>
                    <div style={{ fontSize: 12, color: "var(--ll-muted)" }}>
                      {a.targetUserEmail ? `User: ${a.targetUserEmail} · ` : ""}
                      {a.targetReportTitle ? `Report: ${a.targetReportTitle}` : ""}
                    </div>
                  </div>
                  {(a.status === "OPEN" || a.status === "UNDER_REVIEW") && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {a.status === "OPEN" && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setPendingAction({
                              title: "Start Alert Investigation",
                              description: `Transition ${a.ruleCode} to UNDER_REVIEW.`,
                              submitLabel: "Start Review",
                              onConfirm: async (reason) => {
                                await apiRequest(`/admin/suspicious-activity/${a.id}`, {
                                  method: "PATCH",
                                  accessToken,
                                  withCsrf: true,
                                  body: { status: "UNDER_REVIEW", notes: reason },
                                });
                                setFeedback("Alert marked UNDER_REVIEW.");
                                await loadAlerts();
                              },
                            })
                          }
                        >
                          Investigate
                        </Button>
                      )}
                      <Button
                        size="sm"
                        onClick={() =>
                          setPendingAction({
                            title: "Resolve Alert",
                            description: `Mark ${a.ruleCode} as RESOLVED.`,
                            submitLabel: "Resolve",
                            onConfirm: async (reason) => {
                              await apiRequest(`/admin/suspicious-activity/${a.id}`, {
                                method: "PATCH",
                                accessToken,
                                withCsrf: true,
                                body: { status: "RESOLVED", notes: reason },
                              });
                              setFeedback("Alert resolved.");
                              await loadAlerts();
                            },
                          })
                        }
                      >
                        Resolve
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setPendingAction({
                            title: "Dismiss Alert",
                            description: `Dismiss ${a.ruleCode} as benign.`,
                            submitLabel: "Dismiss",
                            onConfirm: async (reason) => {
                              await apiRequest(`/admin/suspicious-activity/${a.id}`, {
                                method: "PATCH",
                                accessToken,
                                withCsrf: true,
                                body: { status: "DISMISSED", notes: reason },
                              });
                              setFeedback("Alert dismissed.");
                              await loadAlerts();
                            },
                          })
                        }
                      >
                        Dismiss
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <Button
              size="sm"
              variant="secondary"
              disabled={alertPage <= 1}
              onClick={() => setAlertPage((p) => p - 1)}
            >
              Previous
            </Button>
            <span style={{ alignSelf: "center", fontSize: 13 }}>
              Page {alertPage} of {alertTotalPages}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={alertPage >= alertTotalPages}
              onClick={() => setAlertPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </Card>
      ) : null}

      {activeTab === "audit" ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Immutable Audit History</CardTitle>
              <CardDescription>
                Append-only log of moderation, user restriction, and investigation actions.
              </CardDescription>
            </div>
            <select
              aria-label="Audit target type"
              value={auditTargetType}
              onChange={(e) => {
                setAuditTargetType(e.target.value);
                setAuditPage(1);
              }}
              className="ll-input"
              style={{ width: "auto" }}
            >
              <option value="">All Targets</option>
              <option value="REPORT">REPORT</option>
              <option value="USER">USER</option>
              <option value="MODERATION_CASE">MODERATION_CASE</option>
              <option value="SUSPICIOUS_ALERT">SUSPICIOUS_ALERT</option>
            </select>
          </CardHeader>

          {auditLogs.length === 0 ? (
            <p>No audit log entries recorded yet.</p>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {auditLogs.map((l) => (
                <div
                  key={l.id}
                  style={{
                    border: "1px solid var(--ll-border, #e2e8f0)",
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 13,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                    <div>
                      <strong>{l.action}</strong> ({l.targetType} · {l.targetId.slice(0, 8)}…)
                    </div>
                    <span style={{ color: "var(--ll-muted)" }}>
                      {new Date(l.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div style={{ color: "var(--ll-muted)" }}>
                    Actor: {l.actorEmail} ({l.actorRole})
                  </div>
                  <div>Reason: {l.reason}</div>
                </div>
              ))}
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <Button
              size="sm"
              variant="secondary"
              disabled={auditPage <= 1}
              onClick={() => setAuditPage((p) => p - 1)}
            >
              Previous
            </Button>
            <span style={{ alignSelf: "center", fontSize: 13 }}>
              Page {auditPage} of {auditTotalPages}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={auditPage >= auditTotalPages}
              onClick={() => setAuditPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
