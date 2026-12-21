import { useState } from "react";
import { Link } from "react-router-dom";
import { REPORT_CATEGORIES, type PublicItemReport } from "@lostloop/shared";
import { resolveApiAssetUrl } from "../../lib/api-client.js";
import { Badge } from "../ui/Badge.js";

const CATEGORY_LABELS = new Map(REPORT_CATEGORIES.map((c) => [c.value, c.label]));

function formatShortDate(raw: string): string {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function ReportCard({ report }: { report: PublicItemReport }) {
  const firstImage = report.images[0];
  const categoryLabel = CATEGORY_LABELS.get(report.category) ?? report.category;
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <article className="ll-report-card">
      <Link to={`/reports/${report.id}`} className="ll-report-thumb-wrap" style={{ display: "block" }}>
        {firstImage && !imgFailed ? (
          <img
            src={resolveApiAssetUrl(firstImage.url)}
            alt={report.title}
            className="ll-report-thumb"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <div className="ll-report-thumb ll-report-thumb--compact">
            <span>{categoryLabel} · No photo</span>
          </div>
        )}
      </Link>

      <div className="ll-report-body">
        <div className="ll-report-meta">
          <span
            className={`ll-badge ${
              report.reportType === "LOST" ? "ll-badge--lost" : "ll-badge--found"
            }`}
          >
            <span aria-hidden="true">{report.reportType === "LOST" ? "●" : "◆"}</span>
            {report.reportType}
          </span>
          <Badge
            tone={
              report.status === "OPEN" ? "ok" : report.status === "PENDING_RETURN" ? "warn" : "neutral"
            }
          >
            {report.status === "PENDING_RETURN" ? "Awaiting Handover" : report.status}
          </Badge>
        </div>

        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, lineHeight: 1.35 }}>
          <Link to={`/reports/${report.id}`} style={{ color: "inherit" }}>
            {report.title}
          </Link>
        </h3>

        <p style={{ margin: 0, fontSize: 13.5, color: "var(--ll-text-secondary)" }}>
          {categoryLabel} · {report.locationDescription}
        </p>

        <div
          style={{
            marginTop: "auto",
            paddingTop: 8,
            borderTop: "1px solid var(--ll-border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
            fontSize: 12,
            color: "var(--ll-text-muted)",
          }}
        >
          <span>Incident: {formatShortDate(report.incidentDate)}</span>
          <span>Posted: {formatShortDate(report.createdAt)}</span>
        </div>
      </div>
    </article>
  );
}
