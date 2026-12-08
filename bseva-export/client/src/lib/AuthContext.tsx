import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { cacheUser, cachedUser, getToken, logoutApi, meApi, type AuthUser } from "@/lib/api";
import { unregisterFcmToken } from "@/lib/fcm";
import { releaseStaleUiLocks } from "@/lib/releaseStaleUiLocks";

type AuthState = {
  user: AuthUser | null;
  loading: boolean;
  isAuthenticated: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const [checkFailed, setCheckFailed] = useState(false);

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      const me = await meApi();
      cacheUser(me);
      setCheckFailed(false);
      setUser(me);
    } catch (e) {
      const status = (e as { status?: number })?.status;
      if (status === 401 || status === 403) {
        // The server ended this sign-in (expired, signed out elsewhere, password changed, blocked).
        logoutApi();
        setUser(null);
        setCheckFailed(false);
      } else {
        // Couldn't reach the server (weak network, a deploy): stay signed in with the last known user and try
        // again shortly, instead of signing the person out.
        setUser((prev) => prev ?? cachedUser());
        setCheckFailed(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // After a failed check, try again when the tab comes back, the network returns, or in 20 seconds.
  useEffect(() => {
    if (!checkFailed || typeof window === "undefined") return;
    const retry = () => void refresh();
    const timer = window.setTimeout(retry, 20000);
    const onVisible = () => document.visibilityState === "visible" && retry();
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [checkFailed, refresh]);

  const logout = useCallback(async () => {
    await unregisterFcmToken();
    logoutApi();
    setUser(null);
    releaseStaleUiLocks();
  }, []);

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

export function useAuthContext() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider missing");
  return ctx;
}
