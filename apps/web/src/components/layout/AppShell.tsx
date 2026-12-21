import type { ReactNode } from "react";
import { BRAND } from "@lostloop/shared";
import { Navbar } from "./Navbar.js";

export function AppShell({ children }: { children: ReactNode }) {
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
          <div className="ll-footer-pills">
            <span className="ll-footer-pill">AI Multimodal Matching</span>
            <span className="ll-footer-pill">Two-Party Handovers</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
