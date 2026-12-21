import { useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { BRAND } from "@lostloop/shared";
import { useAuth } from "../../context/AuthContext.js";
import { NotificationBell } from "../notifications/NotificationBell.js";

export function Navbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { isAuthenticated, user, logout } = useAuth();
  const navigate = useNavigate();

  const closeMenu = () => setMobileMenuOpen(false);

  const handleLogout = async () => {
    closeMenu();
    await logout();
    navigate("/login");
  };

  return (
    <header className="ll-navbar">
      <div className="ll-container ll-navbar-inner">
        <Link to="/" className="ll-brand" onClick={closeMenu}>
          <span className="ll-brand-mark" aria-hidden="true">
            LL
          </span>
          <span className="ll-brand-text">
            <span className="ll-brand-name">{BRAND.name}</span>
            <span className="ll-brand-tagline">{BRAND.tagline}</span>
          </span>
        </Link>

        <button
          type="button"
          className="ll-nav-toggle"
          aria-expanded={mobileMenuOpen}
          aria-controls="primary-navigation"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
        >
          {mobileMenuOpen ? "Close" : "Menu"}
        </button>

        <nav
          id="primary-navigation"
          aria-label="Primary"
          className={`ll-nav-links ${mobileMenuOpen ? "ll-nav-links--open" : ""}`.trim()}
        >
          <NavLink
            to="/"
            end
            onClick={closeMenu}
            className={({ isActive }) =>
              `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
            }
          >
            Overview
          </NavLink>

          <NavLink
            to="/reports"
            end
            onClick={closeMenu}
            className={({ isActive }) =>
              `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
            }
          >
            Reports
          </NavLink>

          {isAuthenticated && user ? (
            <>
              <NavLink
                to="/reports/new"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ll-nav-link--cta ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Submit Report
              </NavLink>
              <NavLink
                to="/reports/mine"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                My Reports
              </NavLink>
              <NavLink
                to="/claims/mine"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                My Claims
              </NavLink>
              <NavLink
                to="/claims/received"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Claims Received
              </NavLink>
              <NavLink
                to="/matches"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Matches
              </NavLink>
              <NavLink
                to="/handovers"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Handovers
              </NavLink>
              {(user.role === "ADMIN" || user.role === "MODERATOR") && (
                <NavLink
                  to="/admin"
                  onClick={closeMenu}
                  className={({ isActive }) =>
                    `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                  }
                >
                  Admin
                </NavLink>
              )}
              <NotificationBell onNavigate={closeMenu} />
              <NavLink
                to="/profile"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Profile ({user.fullName})
              </NavLink>
              <button type="button" onClick={() => void handleLogout()} className="ll-nav-link">
                Sign Out
              </button>
            </>
          ) : (
            <>
              <NavLink
                to="/login"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Sign In
              </NavLink>
              <NavLink
                to="/register"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ll-nav-link--cta ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Create Account
              </NavLink>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
