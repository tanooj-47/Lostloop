import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "../components/ui/Card.js";
import { Input } from "../components/ui/Input.js";
import { useAuth } from "../context/AuthContext.js";
import { ApiClientError } from "../lib/api-client.js";

export function ProfilePage() {
  const { user, updateProfile, logout, logoutAll } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState(user?.fullName ?? "");
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      <Card className="ll-col-7">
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
    </div>
  );
}
