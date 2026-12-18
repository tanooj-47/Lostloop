import type { ReactNode } from "react";
import { BRAND } from "@lostloop/shared";
import { Navbar, type NavSection } from "./Navbar.js";

export interface AppShellProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  children: ReactNode;
}

export function AppShell({ activeSection, onNavigate, children }: AppShellProps) {
  return (
    <div className="ll-shell">
      <Navbar activeSection={activeSection} onNavigate={onNavigate} />
      <main className="ll-main">
        <div className="ll-container">{children}</div>
      </main>
      <footer className="ll-footer">
        <div className="ll-container ll-footer-inner">
          <span>
            <strong>{BRAND.name}</strong> — {BRAND.tagline}
          </span>
          <span className="ll-mono">Phase 1 · Foundation</span>
        </div>
      </footer>
    </div>
  );
}
