import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { HandoverItem } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { EmptyState } from "../components/ui/EmptyState.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest, resolveApiAssetUrl } from "../lib/api-client.js";

type HandoverTab =
  | "ALL"
  | "AWAITING_ME"
  | "AWAITING_OTHER"
  | "DISPUTED"
  | "RESOLVED"
  | "CANCELLED";

function handoverStatusTone(status: HandoverItem["status"]): "ok" | "warn" | "error" | "neutral" {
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

function handoverStatusLabel(item: HandoverItem): string {
  if (item.status === "RESOLVED") return "Returned & Confirmed";
  if (item.status === "DISPUTED") return "Disputed";
  if (item.status === "CANCELLED") return "Cancelled";
  if (item.status === "CONFIRMED") return "Awaiting Second Confirmation";
  return "Awaiting Handover";
}

function needsMyConfirmation(item: HandoverItem): boolean {
  if (item.status !== "PENDING_HANDOVER" && item.status !== "CONFIRMED") return false;
  if (item.viewerRole === "FINDER") return item.finderConfirmedAt === null;
  if (item.viewerRole === "CLAIMANT") return item.claimantConfirmedAt === null;
  return false;
}

export function HandoversPage() {
  const { accessToken, user } = useAuth();
  const [items, setItems] = useState<HandoverItem[]>([]);
  const [disputes, setDisputes] = useState<HandoverItem[]>([]);
  const [tab, setTab] = useState<HandoverTab>("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isStaff = user?.role === "MODERATOR" || user?.role === "ADMIN";

  const loadHandovers = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const mine = await apiRequest<HandoverItem[]>("/handovers/mine", { accessToken });
      setItems(mine);
      if (isStaff) {
        const modDisputes = await apiRequest<HandoverItem[]>("/handovers/moderation/disputes", {
          accessToken,
        });
        setDisputes(modDisputes);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load handovers.");
    } finally {
      setLoading(false);
    }
  }, [accessToken, isStaff]);

  useEffect(() => {
    void loadHandovers();
  }, [loadHandovers]);

  const filteredItems = useMemo(() => {
    switch (tab) {
      case "AWAITING_ME":
        return items.filter(needsMyConfirmation);
      case "AWAITING_OTHER":
        return items.filter(
          (i) => (i.status === "PENDING_HANDOVER" || i.status === "CONFIRMED") && !needsMyConfirmation(i),
        );
      case "DISPUTED":
        return items.filter((i) => i.status === "DISPUTED");
      case "RESOLVED":
        return items.filter((i) => i.status === "RESOLVED");
      case "CANCELLED":
        return items.filter((i) => i.status === "CANCELLED");
      default:
        return items;
    }
  }, [items, tab]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <section className="ll-page-banner ll-page-banner--mint">
        <CardHeader>
          <div>
            <span className="ll-badge ll-badge--found" style={{ marginBottom: 8 }}>
              Two-Party Return Verification
            </span>
            <CardTitle>Item Handover Center</CardTitle>
            <CardDescription>
              Track two-party physical return confirmations for approved claims. An item is marked
              returned only after both finder and claimant confirm.
            </CardDescription>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadHandovers()} disabled={loading}>
            Refresh
          </Button>
        </CardHeader>

        <div className="ll-tab-bar">
          {(
            [
              ["ALL", "All"],
              ["AWAITING_ME", "Awaiting My Confirmation"],
              ["AWAITING_OTHER", "Awaiting Other Party"],
              ["DISPUTED", "Disputed"],
              ["RESOLVED", "Completed"],
              ["CANCELLED", "Cancelled"],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={tab === value ? "primary" : "secondary"}
              onClick={() => setTab(value)}
            >
              {label}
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
        <Card>
          <p className="ll-card-description" role="status">
            Loading handovers...
          </p>
        </Card>
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon="0"
          title="No handovers to show"
          description="No handovers match the selected filter."
        />
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {filteredItems.map((item) => (
            <Card key={item.id}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 16,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", gap: 14, alignItems: "center", flex: 1 }}>
                  {item.reportImageUrl ? (
                    <img
                      src={resolveApiAssetUrl(item.reportImageUrl)}
                      alt={item.reportTitle}
                      style={{
                        width: 64,
                        height: 64,
                        objectFit: "cover",
                        borderRadius: 8,
                        border: "1px solid var(--ll-border-subtle)",
                      }}
                    />
                  ) : null}
                  <div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <Badge tone={handoverStatusTone(item.status)}>
                        {handoverStatusLabel(item)}
                      </Badge>
                      <Badge tone="neutral">Your Role: {item.viewerRole}</Badge>
                    </div>
                    <h3 style={{ margin: "6px 0 4px", fontSize: 16, color: "var(--ll-ink)" }}>
                      {item.reportTitle}
                    </h3>
                    <p className="ll-card-description" style={{ margin: 0 }}>
                      Finder: {item.finderName} · Claimant: {item.claimantName} ·{" "}
                      {item.reportLocationDescription}
                    </p>
                  </div>
                </div>

                <Link to={`/handovers/${item.id}`} className="ll-btn ll-btn--primary ll-btn--sm">
                  {needsMyConfirmation(item) ? "Confirm Handover" : "View Handover"}
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}

      {isStaff ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Moderator Dispute Queue</CardTitle>
              <CardDescription>
                Disputed handovers requiring manual moderator review and resolution.
              </CardDescription>
            </div>
            <Badge tone={disputes.length > 0 ? "error" : "ok"}>{disputes.length} Disputed</Badge>
          </CardHeader>
          {disputes.length === 0 ? (
            <p className="ll-card-description">No disputed handovers at this time.</p>
          ) : (
            <ul className="ll-kv-list">
              {disputes.map((d) => (
                <li key={d.id} className="ll-kv-row">
                  <span>
                    <strong>{d.reportTitle}</strong> — {d.finderName} / {d.claimantName}
                  </span>
                  <Link to={`/handovers/${d.id}`} className="ll-btn ll-btn--secondary ll-btn--sm">
                    Review Dispute
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </div>
  );
}
