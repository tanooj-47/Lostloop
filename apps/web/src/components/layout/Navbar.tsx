import { useState } from "react";
import { BRAND } from "@lostloop/shared";

export type NavSection = "overview" | "reports" | "matches" | "architecture";

export interface NavbarProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
}

const NAV_ITEMS: ReadonlyArray<{ id: NavSection; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "reports", label: "Reports" },
  { id: "matches", label: "AI Matches" },
  { id: "architecture", label: "Architecture" },
];

export function Navbar({ activeSection, onNavigate }: NavbarProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleSelect = (section: NavSection) => {
    onNavigate(section);
    setMobileMenuOpen(false);
  };

  return (
    <header className="ll-navbar">
      <div className="ll-container ll-navbar-inner">
        <a
          href="#overview"
          className="ll-brand"
          onClick={(e) => {
            e.preventDefault();
            handleSelect("overview");
          }}
        >
          <span className="ll-brand-mark" aria-hidden="true">
            LL
          </span>
          <span className="ll-brand-text">
            <span className="ll-brand-name">{BRAND.name}</span>
            <span className="ll-brand-tagline">{BRAND.tagline}</span>
          </span>
        </a>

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
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className={`ll-nav-link ${
                activeSection === item.id ? "ll-nav-link--active" : ""
              }`.trim()}
              aria-current={activeSection === item.id ? "page" : undefined}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </div>
    </header>
  );
}
