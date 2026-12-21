import { Link } from "react-router-dom";
import { REPORT_CATEGORIES, type PublicItemReport } from "@lostloop/shared";
import { resolveApiAssetUrl } from "../../lib/api-client.js";
import { Badge } from "../ui/Badge.js";

const CATEGORY_LABELS = new Map(REPORT_CATEGORIES.map((c) => [c.value, c.label]));

export function ReportCard({ report }: { report: PublicItemReport }) {
  const firstImage = report.images[0];
  const categoryLabel = CATEGORY_LABELS.get(report.category) ?? report.category;

  return (
    <article className="ll-report-card">
      <Link to={`/reports/${report.id}`} className="ll-report-thumb-wrap" style={{ display: "block" }}>
        {firstImage ? (
          <img
            src={resolveApiAssetUrl(firstImage.url)}
            alt={report.title}
            className="ll-report-thumb"
          />
        ) : (
          <div className="ll-report-thumb">No photograph attached</div>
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

        <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, lineHeight: 1.3 }}>
          <Link to={`/reports/${report.id}`} style={{ color: "inherit" }}>
            {report.title}
          </Link>
        </h3>

        <p style={{ margin: 0, fontSize: 13.5, color: "var(--ll-text-secondary)" }}>
          <strong>{categoryLabel}</strong> · {report.locationDescription}
        </p>

        <div
          style={{
            marginTop: "auto",
            paddingTop: 10,
            borderTop: "1px solid var(--ll-border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 6,
            fontSize: 12,
            color: "var(--ll-text-muted)",
          }}
        >
          <span>Incident: {report.incidentDate}</span>
          <span>Posted: {new Date(report.createdAt).toLocaleDateString()}</span>
        </div>
      </div>
    </article>
  );
}
