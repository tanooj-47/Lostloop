import { useState } from "react";
import { AppShell } from "./components/layout/AppShell.js";
import type { NavSection } from "./components/layout/Navbar.js";
import { OverviewPage } from "./pages/OverviewPage.js";

export function App() {
  const [activeSection, setActiveSection] = useState<NavSection>("overview");

  return (
    <AppShell activeSection={activeSection} onNavigate={setActiveSection}>
      <OverviewPage activeSection={activeSection} onNavigate={setActiveSection} />
    </AppShell>
  );
}

export default App;
