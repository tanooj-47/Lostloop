import type { ReactNode } from "react";
import { BRAND } from "@lostloop/shared";
import { Navbar } from "./Navbar.js";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="ll-shell">
      <Navbar />
      <main className="ll-main">
        <div className="ll-container">{children}</div>
      </main>
      <footer className="ll-footer">
        <div className="ll-container ll-footer-inner">
          <span>
            <strong>{BRAND.name}</strong> — {BRAND.tagline}
          </span>
          <span className="ll-mono">Phase 2 · Auth &amp; Accounts</span>
        </div>
      </footer>
    </div>
  );
}
