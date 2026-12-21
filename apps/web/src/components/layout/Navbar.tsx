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
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </svg>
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
            Home
          </NavLink>
          <NavLink
            to="/reports"
            end
            onClick={closeMenu}
            className={({ isActive }) =>
              `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
            }
          >
            Browse Items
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
                Report an Item
              </NavLink>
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
                to="/reports/new"
                onClick={closeMenu}
                className={({ isActive }) =>
                  `ll-nav-link ${isActive ? "ll-nav-link--active" : ""}`.trim()
                }
              >
                Report an Item
              </NavLink>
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
