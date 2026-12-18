import type { HTMLAttributes, ReactNode } from "react";

export interface CardProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
}

export function Card({ children, className = "", ...props }: CardProps) {
  return (
    <section className={`ll-card ${className}`.trim()} {...props}>
      {children}
    </section>
  );
}

export function CardHeader({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <header className={`ll-card-header ${className}`.trim()}>{children}</header>;
}

export function CardTitle({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <h2 className={`ll-card-title ${className}`.trim()}>{children}</h2>;
}

export function CardDescription({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <p className={`ll-card-description ${className}`.trim()}>{children}</p>;
}
