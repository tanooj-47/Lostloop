import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { OwnerItemReport, ReportStatus } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { SkeletonCardGrid } from "../components/ui/Skeleton.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

export function MyReportsPage() {
  const { accessToken } = useAuth();
  const [filter, setFilter] = useState<"ALL" | ReportStatus>("ALL");
  const [reports, setReports] = useState<OwnerItemReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadMine = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = filter === "ALL" ? "" : `?status=${filter}`;
      const data = await apiRequest<OwnerItemReport[]>(`/reports/mine${query}`, {
        accessToken,
      });
      setReports(data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load your reports.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, filter]);

  useEffect(() => {
    void loadMine();
  }, [loadMine]);

  const handleToggleStatus = async (report: OwnerItemReport) => {
    setBusyId(report.id);
    try {
      const nextStatus: ReportStatus = report.status === "OPEN" ? "CLOSED" : "OPEN";
      await apiRequest(`/reports/${report.id}/status`, {
        method: "PATCH",
        accessToken,
        body: { status: nextStatus },
      });
      await loadMine();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update report status.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      await apiRequest(`/reports/${id}`, {
        method: "DELETE",
        accessToken,
      });
      setConfirmDeleteId(null);
      await loadMine();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to delete report.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="ll-page-banner">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--warn" style={{ marginBottom: 8 }}>
              Owner Workspace
            </span>
            <CardTitle>My Reports</CardTitle>
            <CardDescription>
              Manage your submitted lost and found reports, status, and photographs.
            </CardDescription>
          </div>
          <Link to="/reports/new" className="ll-btn ll-btn--primary ll-btn--sm">
            + New Report
          </Link>
        </CardHeader>

        <div className="ll-tab-bar">
          {(["ALL", "OPEN", "CLOSED"] as const).map((tab) => (
            <Button
              key={tab}
              size="sm"
              variant={filter === tab ? "navy" : "secondary"}
              onClick={() => setFilter(tab)}
            >
              {tab === "ALL" ? "All Reports" : tab === "OPEN" ? "Open" : "Closed"}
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
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p className="ll-card-description" role="status">
            Loading your reports...
          </p>
          <SkeletonCardGrid count={3} />
        </div>
      ) : reports.length === 0 ? (
        <EmptyState
          icon="0"
          title="No reports yet"
          description={`You do not have any ${filter === "ALL" ? "" : filter.toLowerCase() + " "}reports.`}
          action={
            <Link to="/reports/new" className="ll-btn ll-btn--primary ll-btn--sm">
              Submit a Report
            </Link>
          }
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {reports.map((report) => (
            <Card key={report.id}>
              <CardHeader>
                <div>
                  <div style={{ display: "flex", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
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
                  </div>
                  <CardTitle>
                    <Link to={`/reports/${report.id}`} className="ll-link" style={{ color: "inherit" }}>
                      {report.title}
                    </Link>
                  </CardTitle>
                  <CardDescription>
                    {report.locationDescription} · Incident: {report.incidentDate} ·{" "}
                    {report.images.length} photo(s)
                  </CardDescription>
                </div>

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Link to={`/reports/${report.id}`} className="ll-btn ll-btn--secondary ll-btn--sm">
                    View / Edit
                  </Link>
                  {report.status !== "PENDING_RETURN" ? (
                    <Button
                      variant="navy"
                      size="sm"
                      disabled={busyId === report.id}
                      onClick={() => void handleToggleStatus(report)}
                    >
                      {report.status === "OPEN" ? "Close" : "Reopen"}
                    </Button>
                  ) : null}
                  {confirmDeleteId === report.id ? (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busyId === report.id}
                      onClick={() => void handleDelete(report.id)}
                    >
                      Confirm Delete
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId === report.id}
                      onClick={() => setConfirmDeleteId(report.id)}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </CardHeader>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
