import { Link } from "react-router-dom";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";

export function NotFoundPage() {
  return (
    <div style={{ maxWidth: 560, margin: "24px auto 0" }}>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Page Not Found (404)</CardTitle>
            <CardDescription>
              The page you requested does not exist or may have been moved.
            </CardDescription>
          </div>
        </CardHeader>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <Link to="/" className="ll-btn ll-btn--primary ll-btn--sm">
            Go to Overview
          </Link>
          <Link to="/reports" className="ll-btn ll-btn--secondary ll-btn--sm">
            Browse Reports
          </Link>
        </div>
      </Card>
    </div>
  );
}
