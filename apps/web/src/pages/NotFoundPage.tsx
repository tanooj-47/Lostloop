import { Link } from "react-router-dom";
import { EmptyState } from "../components/ui/EmptyState.js";

export function NotFoundPage() {
  return (
    <div style={{ maxWidth: 560, margin: "32px auto 0" }}>
      <EmptyState
        icon="404"
        title="Page Not Found (404)"
        description="The page you requested does not exist or may have been moved."
        action={
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
            <Link to="/" className="ll-btn ll-btn--primary ll-btn--sm">
              Go to Overview
            </Link>
            <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
              Browse Reports
            </Link>
          </div>
        }
      />
    </div>
  );
}
