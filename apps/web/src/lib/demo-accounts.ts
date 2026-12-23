import type { UserRole } from "@lostloop/shared";

export interface DemoCredentialEntry {
  role: UserRole;
  label: string;
  description: string;
  email: string;
  password: string;
}

export function getDemoCredentialSuggestions(): DemoCredentialEntry[] {
  const enabled = import.meta.env.VITE_DEMO_ACCOUNTS_ENABLED === "true";
  if (!enabled) {
    return [];
  }

  const password = (import.meta.env.VITE_DEMO_PASSWORD ?? "").trim();
  if (!password) {
    return [];
  }

  const entries: Array<{
    role: UserRole;
    label: string;
    description: string;
    email: string | undefined;
  }> = [
    {
      role: "USER",
      label: "User",
      description: "Explore reporting and matching",
      email: import.meta.env.VITE_DEMO_USER_EMAIL,
    },
    {
      role: "MODERATOR",
      label: "Moderator",
      description: "Explore moderation features",
      email: import.meta.env.VITE_DEMO_MODERATOR_EMAIL,
    },
    {
      role: "ADMIN",
      label: "Admin",
      description: "Explore administrative features",
      email: import.meta.env.VITE_DEMO_ADMIN_EMAIL,
    },
  ];

  return entries
    .filter((entry): entry is { role: UserRole; label: string; description: string; email: string } =>
      Boolean(entry.email && entry.email.trim()),
    )
    .map((entry) => ({
      role: entry.role,
      label: entry.label,
      description: entry.description,
      email: entry.email.trim(),
      password,
    }));
}
