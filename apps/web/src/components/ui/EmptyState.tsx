import type { ReactNode } from "react";

export interface EmptyStateProps {
  icon?: string;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon = "?", title, description, action }: EmptyStateProps) {
  return (
    <section className="ll-empty-state" aria-live="polite">
      <span className="ll-empty-icon" aria-hidden="true">
        {icon}
      </span>
      <h2 className="ll-card-title">{title}</h2>
      <p className="ll-card-description" style={{ maxWidth: 460 }}>
        {description}
      </p>
      {action ? <div style={{ marginTop: 6 }}>{action}</div> : null}
    </section>
  );
}
