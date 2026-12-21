import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { PaginatedReports, PublicItemReport } from "@lostloop/shared";
import { ReportCard } from "../components/reports/ReportCard.js";
import { Button } from "../components/ui/Button.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { SkeletonCardGrid } from "../components/ui/Skeleton.js";
import { useAuth } from "../context/AuthContext.js";
import { apiRequest } from "../lib/api-client.js";

export function OverviewPage() {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [quickQuery, setQuickQuery] = useState("");
  const [recentReports, setRecentReports] = useState<PublicItemReport[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(true);

  useEffect(() => {
    let active = true;
    setLoadingRecent(true);
    apiRequest<PaginatedReports>("/reports?sort=newest&page=1&limit=6")
      .then((res) => {
        if (active) setRecentReports(res.items ?? []);
      })
      .catch(() => {
        if (active) setRecentReports([]);
      })
      .finally(() => {
        if (active) setLoadingRecent(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleQuickSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickQuery.trim();
    navigate(trimmed ? `/reports?q=${encodeURIComponent(trimmed)}` : "/reports");
  };

  return (
    <>
      <section className="ll-discover-hero" aria-label="LostLoop discovery">
        <div>
          <h1 className="ll-hero-title">Find what was lost. Return what was found.</h1>
          <p className="ll-hero-subtitle">
            Search community lost and found reports, compare suggested matches, and confirm item
            returns through private ownership verification.
          </p>

          <form className="ll-hero-search" onSubmit={handleQuickSearch} role="search">
            <label htmlFor="hero-search-input" className="ll-sr-only">
              Search lost and found items
            </label>
            <input
              id="hero-search-input"
              type="search"
              className="ll-hero-search-input"
              placeholder="Search wallet, keys, backpack, headphones..."
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
            />
            <Button type="submit" variant="primary" size="md">
              Search Items
            </Button>
          </form>

          <div className="ll-hero-actions">
            <Link to="/reports/new?type=LOST" className="ll-btn ll-btn--secondary ll-btn--sm">
              Report Lost Item
            </Link>
            <Link to="/reports/new?type=FOUND" className="ll-btn ll-btn--navy ll-btn--sm">
              Report Found Item
            </Link>
            {isAuthenticated ? (
              <Link to="/reports/mine" className="ll-btn ll-btn--ghost ll-btn--sm">
                My Reports
              </Link>
            ) : null}
          </div>
        </div>

        <div className="ll-steps-compact" aria-label="How LostLoop works">
          <div className="ll-step-row">
            <span className="ll-step-num" aria-hidden="true">
              1
            </span>
            <div>
              <strong style={{ fontSize: 13.5 }}>Post a lost or found item</strong>
              <p style={{ margin: "2px 0 0", fontSize: 12.5, color: "var(--ll-text-secondary)" }}>
                Share public photos and location clues while keeping private identifiers hidden.
              </p>
            </div>
          </div>
          <div className="ll-step-row">
            <span className="ll-step-num" aria-hidden="true">
              2
            </span>
            <div>
              <strong style={{ fontSize: 13.5 }}>Review suggested matches</strong>
              <p style={{ margin: "2px 0 0", fontSize: 12.5, color: "var(--ll-text-secondary)" }}>
                LostLoop surfaces compatible lost and found reports automatically.
              </p>
            </div>
          </div>
          <div className="ll-step-row">
            <span className="ll-step-num" aria-hidden="true">
              3
            </span>
            <div>
              <strong style={{ fontSize: 13.5 }}>Verify ownership &amp; hand over</strong>
              <p style={{ margin: "2px 0 0", fontSize: 12.5, color: "var(--ll-text-secondary)" }}>
                Owners submit private proof and both parties confirm when the item is returned.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="recent-reports-heading">
        <div className="ll-page-header" style={{ marginBottom: 16 }}>
          <div>
            <h2 id="recent-reports-heading" className="ll-page-title" style={{ fontSize: 20 }}>
              Recently Reported Items
            </h2>
            <p className="ll-page-subtitle">
              Latest open lost and found listings from the community.
            </p>
          </div>
          <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
            Browse All Reports
          </Link>
        </div>

        {loadingRecent ? (
          <SkeletonCardGrid count={3} />
        ) : recentReports.length === 0 ? (
          <EmptyState
            icon="0"
            title="No public reports yet"
            description="Be the first to report a lost or found item in the community."
            action={
              <Link to="/reports/new" className="ll-btn ll-btn--primary ll-btn--sm">
                Report an Item
              </Link>
            }
          />
        ) : (
          <div className="ll-report-grid">
            {recentReports.map((report) => (
              <ReportCard key={report.id} report={report} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}
