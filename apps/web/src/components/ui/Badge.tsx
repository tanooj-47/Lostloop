import type { ReactNode } from "react";

export type BadgeTone = "ok" | "warn" | "error" | "neutral";

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
}

export function Badge({ tone = "neutral", children }: BadgeProps) {
  return <span className={`ll-badge ll-badge--${tone}`}>{children}</span>;
}
