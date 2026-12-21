import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { NotificationPreferences } from "@lostloop/shared";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError, apiRequest } from "../lib/api-client.js";

export function ProfilePage() {
  const { user, accessToken, updateProfile, logout, logoutAll } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState(user?.fullName ?? "");
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [prefsLoading, setPrefsLoading] = useState(true);
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [prefsMessage, setPrefsMessage] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);

  useEffect(() => {
    if (!accessToken) {
      setPrefsLoading(false);
      return;
    }
    let active = true;
    setPrefsLoading(true);
    setPrefsError(null);
    apiRequest<NotificationPreferences>("/notifications/preferences", { accessToken })
      .then((data) => {
        if (active) setPrefs(data);
      })
      .catch((err) => {
        if (active) {
          setPrefsError(
            err instanceof ApiClientError ? err.message : "Failed to load notification preferences.",
          );
        }
      })
      .finally(() => {
        if (active) setPrefsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken]);

  const handleSavePreferences = async (e: FormEvent) => {
    e.preventDefault();
    if (!prefs || !accessToken) return;
    setPrefsSaving(true);
    setPrefsMessage(null);
    setPrefsError(null);
    try {
      const updated = await apiRequest<NotificationPreferences>("/notifications/preferences", {
        method: "PATCH",
        accessToken,
        withCsrf: true,
        body: {
          inAppEnabled: prefs.inAppEnabled,
          emailEnabled: prefs.emailEnabled,
          matchEmailEnabled: prefs.matchEmailEnabled,
          claimEmailEnabled: prefs.claimEmailEnabled,
        },
      });
      setPrefs(updated);
      setPrefsMessage("Notification preferences saved.");
    } catch (err) {
      setPrefsError(
        err instanceof ApiClientError ? err.message : "Failed to save notification preferences.",
      );
    } finally {
      setPrefsSaving(false);
    }
  };

  if (!user) {
    return null;
  }

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);

    if (fullName.trim().length < 2) {
      setError("Full name must be at least 2 characters.");
      return;
    }

    const trimmedAvatar = avatarUrl.trim();
    if (trimmedAvatar && !trimmedAvatar.startsWith("http://") && !trimmedAvatar.startsWith("https://")) {
      setError("Avatar URL must start with http:// or https://");
      return;
    }

    setSaving(true);
    try {
      await updateProfile({
        fullName: fullName.trim(),
        avatarUrl: trimmedAvatar ? trimmedAvatar : null,
      });
      setMessage("Profile updated successfully.");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to update profile.");
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate("/login");
  };

  const handleLogoutAll = async () => {
    await logoutAll();
    navigate("/login");
  };

  const initials = user.fullName
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <div className="ll-grid">
      <Card className="ll-col-7 ll-card--expressive">
        <CardHeader>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            {user.avatarUrl ? (
              <img src={user.avatarUrl} alt={user.fullName} className="ll-avatar" />
            ) : (
              <span className="ll-avatar" aria-hidden="true">
                {initials || "LL"}
              </span>
            )}
            <div>
              <CardTitle>Profile Settings</CardTitle>
              <CardDescription>Manage your LostLoop display name and avatar URL.</CardDescription>
            </div>
          </div>
          <Badge tone={user.emailVerified ? "ok" : "warn"}>
            {user.emailVerified ? "Verified" : "Unverified"}
          </Badge>
        </CardHeader>

        {error ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {error}
          </div>
        ) : null}

        {message ? (
          <div className="ll-alert ll-alert--ok" role="status">
            {message}
          </div>
        ) : null}

        <form className="ll-form" onSubmit={(e) => void handleSave(e)} noValidate>
          <Input
            label="Full Name"
            type="text"
            name="fullName"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
          />
          <Input
            label="Avatar URL (optional)"
            type="url"
            name="avatarUrl"
            placeholder="https://example.com/avatar.png"
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
          />
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "Saving..." : "Save Profile"}
          </Button>
        </form>
      </Card>

      <Card className="ll-col-5">
        <CardHeader>
          <div>
            <CardTitle>Account &amp; Sessions</CardTitle>
            <CardDescription>Account metadata and session security controls.</CardDescription>
          </div>
          <Badge tone="neutral">{user.role}</Badge>
        </CardHeader>

        <ul className="ll-kv-list">
          <li className="ll-kv-row">
            <span>Email</span>
            <span className="ll-mono">{user.email}</span>
          </li>
          <li className="ll-kv-row">
            <span>Account Status</span>
            <Badge tone={user.isActive ? "ok" : "error"}>
              {user.isActive ? "Active" : "Inactive"}
            </Badge>
          </li>
          <li className="ll-kv-row">
            <span>Last Login</span>
            <span className="ll-mono">
              {user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : "First session"}
            </span>
          </li>
        </ul>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 8 }}>
          <Button variant="secondary" size="sm" onClick={() => void handleLogout()}>
            Sign Out
          </Button>
          <Button variant="navy" size="sm" onClick={() => void handleLogoutAll()}>
            Sign Out All Devices
          </Button>
        </div>
      </Card>

      <Card className="ll-col-12">
        <CardHeader>
          <div>
            <CardTitle>Notification Preferences</CardTitle>
            <CardDescription>
              Control in-app alerts and email delivery for AI matches and ownership claims.
            </CardDescription>
          </div>
        </CardHeader>

        {prefsError ? (
          <div className="ll-alert ll-alert--error" role="alert">
            {prefsError}
          </div>
        ) : null}

        {prefsMessage ? (
          <div className="ll-alert ll-alert--ok" role="status">
            {prefsMessage}
          </div>
        ) : null}

        {prefsLoading ? (
          <p className="ll-card-description" role="status">
            Loading notification preferences...
          </p>
        ) : prefs ? (
          <form className="ll-form" onSubmit={(e) => void handleSavePreferences(e)}>
            <label className="ll-toggle-row">
              <span>
                <strong style={{ display: "block", fontSize: 14 }}>In-App Notifications</strong>
                <span style={{ fontSize: 13, color: "var(--ll-text-muted)" }}>
                  Show alerts in the LostLoop notification bell for matches and claims.
                </span>
              </span>
              <input
                type="checkbox"
                checked={prefs.inAppEnabled}
                onChange={(e) => setPrefs({ ...prefs, inAppEnabled: e.target.checked })}
              />
            </label>

            <label className="ll-toggle-row">
              <span>
                <strong style={{ display: "block", fontSize: 14 }}>Email Notifications</strong>
                <span style={{ fontSize: 13, color: "var(--ll-text-muted)" }}>
                  Master toggle for all LostLoop notification emails.
                </span>
              </span>
              <input
                type="checkbox"
                checked={prefs.emailEnabled}
                onChange={(e) => setPrefs({ ...prefs, emailEnabled: e.target.checked })}
              />
            </label>

            <label className="ll-toggle-row">
              <span>
                <strong style={{ display: "block", fontSize: 14 }}>Potential AI Match Emails</strong>
                <span style={{ fontSize: 13, color: "var(--ll-text-muted)" }}>
                  Receive an email when a high-confidence AI match is detected.
                </span>
              </span>
              <input
                type="checkbox"
                checked={prefs.matchEmailEnabled}
                disabled={!prefs.emailEnabled}
                onChange={(e) => setPrefs({ ...prefs, matchEmailEnabled: e.target.checked })}
              />
            </label>

            <label className="ll-toggle-row">
              <span>
                <strong style={{ display: "block", fontSize: 14 }}>Claim Activity Emails</strong>
                <span style={{ fontSize: 13, color: "var(--ll-text-muted)" }}>
                  Receive emails when claims are submitted, approved, rejected, or withdrawn.
                </span>
              </span>
              <input
                type="checkbox"
                checked={prefs.claimEmailEnabled}
                disabled={!prefs.emailEnabled}
                onChange={(e) => setPrefs({ ...prefs, claimEmailEnabled: e.target.checked })}
              />
            </label>

            <div>
              <Button type="submit" variant="primary" disabled={prefsSaving}>
                {prefsSaving ? "Saving Preferences..." : "Save Notification Preferences"}
              </Button>
            </div>
          </form>
        ) : null}
      </Card>
    </div>
  );
}
