import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { NotificationItem, NotificationType, PaginatedNotifications } from "@lostloop/shared";
import { useAuth } from "../../context/AuthContext.js";
import { ApiClientError, apiRequest } from "../../lib/api-client.js";

function formatRelativeTime(isoDate: string): string {
  const diffMs = Date.now() - new Date(isoDate).getTime();
  const diffSec = Math.max(0, Math.floor(diffMs / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(isoDate).toLocaleDateString();
}

function notificationIcon(type: NotificationType): string {
  switch (type) {
    case "NEW_POTENTIAL_MATCH":
      return "✨";
    case "NEW_CLAIM":
      return "📋";
    case "CLAIM_APPROVED":
      return "✅";
    case "CLAIM_REJECTED":
      return "⚠️";
    case "CLAIM_WITHDRAWN":
      return "↩️";
    case "MATCH_RESOLVED":
      return "🔗";
    case "HANDOVER_REQUIRED":
      return "🤝";
    case "HANDOVER_CONFIRMED":
      return "✔️";
    case "HANDOVER_COMPLETED":
      return "🎉";
    case "HANDOVER_DISPUTED":
      return "🚨";
    case "HANDOVER_RESOLVED":
      return "⚖️";
    case "HANDOVER_CANCELLED":
      return "🚫";
    default:
      return "🔔";
  }
}

function resolveNotificationPath(item: NotificationItem): string | null {
  if (item.relatedHandoverId) return `/handovers/${item.relatedHandoverId}`;
  if (item.relatedMatchId) return `/matches/${item.relatedMatchId}`;
  if (item.relatedClaimId) return `/claims/${item.relatedClaimId}`;
  if (item.relatedReportId) return `/reports/${item.relatedReportId}`;
  return null;
}

export function NotificationBell({ onNavigate }: { onNavigate?: () => void }) {
  const { accessToken, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchUnreadCount = useCallback(async () => {
    if (!accessToken || !isAuthenticated) return;
    try {
      const data = await apiRequest<{ unreadCount: number }>("/notifications/unread-count", {
        accessToken,
      });
      setUnreadCount(data.unreadCount);
    } catch {
      // Keep existing badge count on transient errors
    }
  }, [accessToken, isAuthenticated]);

  const fetchList = useCallback(
    async (targetPage: number, append: boolean) => {
      if (!accessToken) return;
      setLoading(true);
      setError(null);
      try {
        const data = await apiRequest<PaginatedNotifications>(
          `/notifications?page=${targetPage}&limit=10&unreadOnly=${unreadOnly ? "true" : "false"}`,
          { accessToken },
        );
        setUnreadCount(data.unreadCount);
        setPage(data.pagination.page);
        setTotalPages(data.pagination.totalPages);
        setItems((prev) => (append ? [...prev, ...data.items] : data.items));
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : "Failed to load notifications.");
      } finally {
        setLoading(false);
      }
    },
    [accessToken, unreadOnly],
  );

  useEffect(() => {
    if (isAuthenticated && accessToken) {
      void fetchUnreadCount();
    } else {
      setUnreadCount(0);
      setItems([]);
      setOpen(false);
    }
  }, [isAuthenticated, accessToken, fetchUnreadCount]);

  useEffect(() => {
    if (open && isAuthenticated && accessToken) {
      void fetchList(1, false);
    }
  }, [open, unreadOnly, isAuthenticated, accessToken, fetchList]);

  useEffect(() => {
    if (!open) return;

    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  if (!isAuthenticated) {
    return null;
  }

  const handleMarkRead = async (item: NotificationItem) => {
    if (!accessToken || item.readAt) return;
    setBusyId(item.id);
    try {
      const updated = await apiRequest<NotificationItem>(`/notifications/${item.id}/read`, {
        method: "PATCH",
        accessToken,
        withCsrf: true,
      });
      setItems((prev) =>
        unreadOnly
          ? prev.filter((n) => n.id !== item.id)
          : prev.map((n) => (n.id === item.id ? updated : n)),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to mark notification read.");
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (!accessToken || unreadCount === 0) return;
    setBusyId("all");
    setError(null);
    try {
      await apiRequest<{ updatedCount: number }>("/notifications/read-all", {
        method: "PATCH",
        accessToken,
        withCsrf: true,
      });
      const nowIso = new Date().toISOString();
      setItems((prev) =>
        unreadOnly ? [] : prev.map((n) => (n.readAt ? n : { ...n, readAt: nowIso })),
      );
      setUnreadCount(0);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to mark all as read.");
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenNotification = async (item: NotificationItem) => {
    if (!item.readAt) {
      await handleMarkRead(item);
    }
    const targetPath = resolveNotificationPath(item);
    setOpen(false);
    onNavigate?.();
    if (targetPath) {
      navigate(targetPath);
    }
  };

  return (
    <div className="ll-notif-wrap" ref={containerRef}>
      <button
        type="button"
        className="ll-nav-link ll-notif-bell"
        aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Notifications"}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span aria-hidden="true">🔔</span>
        <span className="ll-notif-bell-label">Alerts</span>
        {unreadCount > 0 ? (
          <span className="ll-notif-badge" data-testid="notif-unread-badge">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          className="ll-notif-dropdown"
          role="region"
          aria-label="Notification center"
        >
          <div className="ll-notif-header">
            <div>
              <strong style={{ fontSize: 14, color: "var(--ll-navy-900)" }}>Notifications</strong>
              <span style={{ display: "block", fontSize: 12, color: "var(--ll-text-muted)" }}>
                {unreadCount} unread
              </span>
            </div>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <button
                type="button"
                className={`ll-notif-chip ${unreadOnly ? "ll-notif-chip--active" : ""}`.trim()}
                onClick={() => setUnreadOnly((prev) => !prev)}
              >
                {unreadOnly ? "Unread Only" : "All"}
              </button>
              <button
                type="button"
                className="ll-notif-chip"
                disabled={unreadCount === 0 || busyId === "all"}
                onClick={() => void handleMarkAllRead()}
              >
                Mark all read
              </button>
            </div>
          </div>

          {error ? (
            <div className="ll-alert ll-alert--error" role="alert" style={{ margin: 12 }}>
              {error}
            </div>
          ) : null}

          <div className="ll-notif-list">
            {loading && items.length === 0 ? (
              <p className="ll-notif-empty" role="status">
                Loading notifications...
              </p>
            ) : items.length === 0 ? (
              <p className="ll-notif-empty">
                {unreadOnly ? "No unread notifications." : "No notifications yet."}
              </p>
            ) : (
              items.map((item) => (
                <div
                  key={item.id}
                  className={`ll-notif-item ${!item.readAt ? "ll-notif-item--unread" : ""}`.trim()}
                >
                  <button
                    type="button"
                    className="ll-notif-item-btn"
                    onClick={() => void handleOpenNotification(item)}
                  >
                    <span className="ll-notif-icon" aria-hidden="true">
                      {notificationIcon(item.type)}
                    </span>
                    <span className="ll-notif-body">
                      <span className="ll-notif-title">{item.title}</span>
                      <span className="ll-notif-msg">{item.message}</span>
                      <span className="ll-notif-time">{formatRelativeTime(item.createdAt)}</span>
                    </span>
                  </button>
                  {!item.readAt ? (
                    <button
                      type="button"
                      className="ll-notif-read-btn"
                      disabled={busyId === item.id}
                      aria-label={`Mark "${item.title}" as read`}
                      onClick={() => void handleMarkRead(item)}
                    >
                      Mark read
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>

          {page < totalPages ? (
            <div className="ll-notif-footer">
              <button
                type="button"
                className="ll-btn ll-btn--secondary ll-btn--sm"
                disabled={loading}
                onClick={() => void fetchList(page + 1, true)}
              >
                {loading ? "Loading..." : "Load more"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
