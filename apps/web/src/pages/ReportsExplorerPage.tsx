import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  REPORT_CATEGORIES,
  type PaginatedReports,
  type ReportCategory,
  type ReportStatus,
  type ReportType,
} from "@lostloop/shared";
import { ReportCard } from "../components/reports/ReportCard.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

export function ReportsExplorerPage() {
  const { isAuthenticated } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const [search, setSearch] = useState(() => searchParams.get("q") ?? "");
  const [reportType, setReportType] = useState<"" | ReportType>(
    () => (searchParams.get("reportType") as "" | ReportType) ?? "",
  );
  const [category, setCategory] = useState<"" | ReportCategory>(
    () => (searchParams.get("category") as "" | ReportCategory) ?? "",
  );
  const [status, setStatus] = useState<"" | ReportStatus>(
    () => (searchParams.get("status") as "" | ReportStatus) ?? "",
  );
  const [dateFrom, setDateFrom] = useState(() => searchParams.get("dateFrom") ?? "");
  const [dateTo, setDateTo] = useState(() => searchParams.get("dateTo") ?? "");
  const [sort, setSort] = useState<"newest" | "oldest">(
    () => (searchParams.get("sort") === "oldest" ? "oldest" : "newest"),
  );
  const [page, setPage] = useState(() => Math.max(Number(searchParams.get("page") ?? 1), 1));

  const [data, setData] = useState<PaginatedReports | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set("q", search.trim());
      if (reportType) params.set("reportType", reportType);
      if (category) params.set("category", category);
      if (status) params.set("status", status);
      if (dateFrom) params.set("dateFrom", dateFrom);
      if (dateTo) params.set("dateTo", dateTo);
      params.set("sort", sort);
      params.set("page", String(page));
      params.set("limit", "9");

      setSearchParams(params, { replace: true });
      const result = await apiRequest<PaginatedReports>(`/reports?${params.toString()}`);
      setData(result);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load reports.");
    } finally {
      setLoading(false);
    }
  }, [search, reportType, category, status, dateFrom, dateTo, sort, page, setSearchParams]);

  useEffect(() => {
    void loadReports();
  }, [loadReports]);

  const clearFilters = () => {
    setSearch("");
    setReportType("");
    setCategory("");
    setStatus("");
    setDateFrom("");
    setDateTo("");
    setSort("newest");
    setPage(1);
  };

  return (
    <>
      <Card style={{ marginBottom: 22 }}>
        <CardHeader>
          <div>
            <CardTitle>Reports Explorer</CardTitle>
            <CardDescription>
              Browse publicly visible lost and found item reports across the community.
            </CardDescription>
          </div>
          {isAuthenticated ? (
            <Link to="/reports/new" className="ll-btn ll-btn--primary ll-btn--sm">
              + Submit Report
            </Link>
          ) : (
            <Link to="/login" className="ll-btn ll-btn--secondary ll-btn--sm">
              Sign in to Report
            </Link>
          )}
        </CardHeader>

        <div className="ll-filter-bar">
          <Input
            label="Search"
            placeholder="Search title or description..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />

          <div className="ll-field">
            <label htmlFor="filter-type" className="ll-field-label">
              Type
            </label>
            <select
              id="filter-type"
              className="ll-select"
              value={reportType}
              onChange={(e) => {
                setReportType(e.target.value as "" | ReportType);
                setPage(1);
              }}
            >
              <option value="">All Types</option>
              <option value="LOST">Lost</option>
              <option value="FOUND">Found</option>
            </select>
          </div>

          <div className="ll-field">
            <label htmlFor="filter-category" className="ll-field-label">
              Category
            </label>
            <select
              id="filter-category"
              className="ll-select"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value as "" | ReportCategory);
                setPage(1);
              }}
            >
              <option value="">All Categories</option>
              {REPORT_CATEGORIES.map((cat) => (
                <option key={cat.value} value={cat.value}>
                  {cat.label}
                </option>
              ))}
            </select>
          </div>

          <div className="ll-field">
            <label htmlFor="filter-status" className="ll-field-label">
              Status
            </label>
            <select
              id="filter-status"
              className="ll-select"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as "" | ReportStatus);
                setPage(1);
              }}
            >
              <option value="">All Statuses</option>
              <option value="OPEN">Open</option>
              <option value="CLOSED">Closed</option>
            </select>
          </div>

          <div className="ll-field">
            <label htmlFor="filter-sort" className="ll-field-label">
              Sort
            </label>
            <select
              id="filter-sort"
              className="ll-select"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as "newest" | "oldest");
                setPage(1);
              }}
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
            </select>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            gap: 12,
            flexWrap: "wrap",
            alignItems: "flex-end",
          }}
        >
          <div style={{ minWidth: 160 }}>
            <Input
              label="Incident From"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div style={{ minWidth: 160 }}>
            <Input
              label="Incident To"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <Button variant="secondary" size="sm" onClick={clearFilters}>
            Clear Filters
          </Button>
        </div>
      </Card>

      {error ? (
        <div className="ll-alert ll-alert--error" role="alert">
          {error}
        </div>
      ) : loading ? (
        <Card>
          <p className="ll-card-description" role="status">
            Loading reports...
          </p>
        </Card>
      ) : !data || data.items.length === 0 ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>No matching reports found</CardTitle>
              <CardDescription>
                Try adjusting your search or filter criteria, or submit a new report.
              </CardDescription>
            </div>
          </CardHeader>
        </Card>
      ) : (
        <>
          <div className="ll-report-grid">
            {data.items.map((report) => (
              <ReportCard key={report.id} report={report} />
            ))}
          </div>

          <div className="ll-pagination">
            <span style={{ fontSize: 13.5, color: "var(--ll-text-secondary)" }}>
              Showing page {data.pagination.page} of {data.pagination.totalPages} (
              {data.pagination.total} total)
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
    </>
  );
}
