import { useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { BRAND } from "@lostloop/shared";
import { useAuth } from "../../context/AuthContext.js";
import { NotificationBell } from "../notifications/NotificationBell.js";
import { Navbar } from "./Navbar.js";

function BrandLogo() {
  return (
    <span className="ll-brand-mark" aria-hidden="true">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { isAuthenticated, user, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const closeSidebar = () => setSidebarOpen(false);

  const handleLogout = async () => {
    closeSidebar();
    await logout();
    navigate("/login");
  };

  if (!isAuthenticated || !user) {
    return (
      <div className="ll-shell">
        <a href="#main-content" className="ll-skip-link">
          Skip to main content
        </a>
        <Navbar />
        <main id="main-content" className="ll-main">
          <div className="ll-container">{children}</div>
        </main>
        <footer className="ll-footer">
          <div className="ll-container ll-footer-inner">
            <span>
              <strong>{BRAND.name}</strong> — {BRAND.tagline}
            </span>
            <nav aria-label="Footer" className="ll-footer-links">
              <Link to="/reports" className="ll-link">
                Browse Items
              </Link>
              <Link to="/reports/new" className="ll-link">
                Report an Item
              </Link>
              <Link to="/login" className="ll-link">
                Sign In
              </Link>
            </nav>
          </div>
        </footer>
      </div>
    );
  }

  return (
    <div className="ll-workspace">
      <a href="#main-content" className="ll-skip-link">
        Skip to main content
      </a>

      <div
        className={`ll-sidebar-backdrop ${sidebarOpen ? "ll-sidebar-backdrop--open" : ""}`.trim()}
        onClick={closeSidebar}
        aria-hidden="true"
      />

      <aside
        id="workspace-sidebar"
        aria-label="Workspace navigation"
        className={`ll-sidebar ${sidebarOpen ? "ll-sidebar--open" : ""}`.trim()}
      >
        <Link to="/" className="ll-brand" onClick={closeSidebar} style={{ padding: "4px 6px" }}>
          <BrandLogo />
          <span className="ll-brand-text">
            <span className="ll-brand-name">{BRAND.name}</span>
            <span className="ll-brand-tagline">Community Lost &amp; Found</span>
          </span>
        </Link>

        <Link
          to="/reports/new"
          onClick={closeSidebar}
          className="ll-btn ll-btn--primary ll-btn--md"
          style={{ width: "100%" }}
        >
          + Report an Item
        </Link>

        <nav aria-label="Primary" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="ll-sidebar-section">
            <span className="ll-sidebar-label">Discover</span>
            <NavLink
              to="/"
              end
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              Home
            </NavLink>
            <NavLink
              to="/reports"
              end
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              Browse Items
            </NavLink>
            <NavLink
              to="/matches"
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              Matches
            </NavLink>
          </div>

          <div className="ll-sidebar-section">
            <span className="ll-sidebar-label">My Activity</span>
            <NavLink
              to="/reports/mine"
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              My Reports
            </NavLink>
            <NavLink
              to="/claims/mine"
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              My Claims
            </NavLink>
            <NavLink
              to="/claims/received"
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              Claims Received
            </NavLink>
            <NavLink
              to="/handovers"
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              Handovers
            </NavLink>
          </div>

          <div className="ll-sidebar-section">
            <span className="ll-sidebar-label">Account</span>
            <NavLink
              to="/profile"
              onClick={closeSidebar}
              className={({ isActive }) =>
                `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
              }
            >
              Profile ({user.fullName})
            </NavLink>
          </div>

          {(user.role === "ADMIN" || user.role === "MODERATOR") && (
            <div className="ll-sidebar-section">
              <span className="ll-sidebar-label">Administration</span>
              <NavLink
                to="/admin"
                onClick={closeSidebar}
                className={({ isActive }) =>
                  `ll-sidebar-link ${isActive ? "ll-sidebar-link--active" : ""}`.trim()
                }
              >
                Admin
              </NavLink>
            </div>
          )}
        </nav>
      </aside>

      <div className="ll-workspace-body">
        <header className="ll-workspace-topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              type="button"
              className="ll-nav-toggle"
              aria-expanded={sidebarOpen}
              aria-controls="workspace-sidebar"
              onClick={() => setSidebarOpen((prev) => !prev)}
            >
              {sidebarOpen ? "Close" : "Menu"}
            </button>
            <span className="ll-workspace-topbar-tagline">
              {BRAND.tagline}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <NotificationBell onNavigate={closeSidebar} />
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="ll-btn ll-btn--ghost ll-btn--sm"
            >
              Sign Out
            </button>
          </div>
        </header>

        <main id="main-content" className="ll-workspace-main">
          {children}
        </main>
      </div>
    </div>
  );
}
