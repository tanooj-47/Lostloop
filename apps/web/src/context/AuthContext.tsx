import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AuthSessionData, MessageResponse, UserProfile } from "@lostloop/shared";
import { apiRequest, getCookieValue } from "../lib/api-client.js";

interface AuthContextValue {
  user: UserProfile | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isInitializing: boolean;
  login: (input: { email: string; password: string }) => Promise<UserProfile>;
  register: (input: {
    email: string;
    password: string;
    fullName: string;
  }) => Promise<{ user: UserProfile; message: string }>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshSession: () => Promise<boolean>;
  updateProfile: (input: { fullName?: string; avatarUrl?: string | null }) => Promise<UserProfile>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const refreshInFlightRef = useRef<Promise<boolean> | null>(null);

  const refreshSession = useCallback(async (): Promise<boolean> => {
    if (refreshInFlightRef.current) {
      return refreshInFlightRef.current;
    }

    const promise = (async () => {
      try {
        const session = await apiRequest<AuthSessionData>("/auth/refresh", {
          method: "POST",
          withCsrf: true,
        });
        setAccessToken(session.accessToken);
        setUser(session.user);
        return true;
      } catch {
        setAccessToken(null);
        setUser(null);
        return false;
      } finally {
        refreshInFlightRef.current = null;
      }
    })();

    refreshInFlightRef.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (getCookieValue("lostloop_has_session") === "1") {
        await refreshSession();
      }
      if (active) {
        setIsInitializing(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshSession]);

  const login = useCallback(async (input: { email: string; password: string }) => {
    const session = await apiRequest<AuthSessionData>("/auth/login", {
      method: "POST",
      body: input,
    });
    setAccessToken(session.accessToken);
    setUser(session.user);
    return session.user;
  }, []);

  const register = useCallback(
    async (input: { email: string; password: string; fullName: string }) => {
      return apiRequest<{ user: UserProfile; message: string }>("/auth/register", {
        method: "POST",
        body: input,
      });
    },
    [],
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest<MessageResponse>("/auth/logout", {
        method: "POST",
        withCsrf: true,
      });
    } finally {
      setAccessToken(null);
      setUser(null);
    }
  }, []);

  const logoutAll = useCallback(async () => {
    try {
      await apiRequest<MessageResponse>("/auth/logout-all", {
        method: "POST",
        accessToken,
        withCsrf: true,
      });
    } finally {
      setAccessToken(null);
      setUser(null);
    }
  }, [accessToken]);

  const updateProfile = useCallback(
    async (input: { fullName?: string; avatarUrl?: string | null }) => {
      const updated = await apiRequest<UserProfile>("/users/me", {
        method: "PATCH",
        accessToken,
        body: input,
      });
      setUser(updated);
      return updated;
    },
    [accessToken],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      accessToken,
      isAuthenticated: Boolean(user && accessToken),
      isInitializing,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
      updateProfile,
    }),
    [
      user,
      accessToken,
      isInitializing,
      login,
      register,
      logout,
      logoutAll,
      refreshSession,
      updateProfile,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
