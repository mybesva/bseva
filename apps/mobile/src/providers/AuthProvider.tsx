import { ApiError } from "@bseva/api-client";
import type { AuthUser } from "@bseva/types";
import { TOKEN_KEY } from "@bseva/tokens";
import * as SecureStore from "expo-secure-store";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { apiClient } from "@/services/api";
import { unregisterPushToken } from "@/services/push";
import { cacheUser, cachedUser } from "@/services/sessionCache";

type AuthValue = {
  user: AuthUser | null;
  loading: boolean;
  isAuthenticated: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkFailed, setCheckFailed] = useState(false);

  const refresh = useCallback(async () => {
    let token: string | null = null;
    try {
      token = await SecureStore.getItemAsync(TOKEN_KEY);
    } catch {
      setUser(null);
      setLoading(false);
      return;
    }
    if (!token) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await apiClient.me();
      await cacheUser(me);
      setCheckFailed(false);
      setUser(me);
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 401 || status === 403) {
        // The server ended this sign-in (expired, signed out elsewhere, password changed, blocked).
        await apiClient.logout();
        await cacheUser(null);
        setUser(null);
        setCheckFailed(false);
        client.clear();
      } else {
        // Couldn't reach the server (weak network, a deploy): stay signed in with the last known user and try
        // again shortly, instead of showing the login screen.
        const cached = await cachedUser();
        setUser((prev) => prev ?? cached);
        setCheckFailed(true);
      }
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // After a failed check, try again when the app comes back to the foreground, or in 20 seconds.
  useEffect(() => {
    if (!checkFailed) return;
    const timer = setTimeout(() => void refresh(), 20000);
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") void refresh();
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
  }, [checkFailed, refresh]);

  const logout = useCallback(async () => {
    await unregisterPushToken();
    await apiClient.logout();
    await cacheUser(null);
    setUser(null);
    // The next person to sign in on this phone must not see this person's bookings, wallet or kitchen.
    client.clear();
  }, [client]);

  const value = useMemo(
    () => ({
      user,
      loading,
      isAuthenticated: Boolean(user),
      refresh,
      logout,
    }),
    [user, loading, refresh, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider missing");
  return ctx;
}
