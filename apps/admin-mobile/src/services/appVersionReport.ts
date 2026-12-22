import Constants from "expo-constants";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { apiClient } from "@/services/api";

const REPORT_EVERY_MS = 6 * 60 * 60 * 1000;

// The Admin app has no expo-application; the build's own config carries its version and bundle id.
function installedApp() {
  const cfg = Constants.expoConfig;
  const ios = Platform.OS === "ios";
  const build = ios ? cfg?.ios?.buildNumber : cfg?.android?.versionCode;
  return {
    bundle_id: String((ios ? cfg?.ios?.bundleIdentifier : cfg?.android?.package) || ""),
    platform: Platform.OS,
    version: String(cfg?.version || ""),
    build: build == null ? null : String(build),
    os_version: String(Platform.Version),
  };
}

/**
 * Tells the server which version of the app this user has: when they sign in or open the app, and again when they
 * come back to it hours later. Admin sees how many users have updated. Failures are ignored.
 */
export function useReportAppVersion(userId: string | undefined) {
  useEffect(() => {
    if (!userId) return;
    let lastSent = 0;
    async function report() {
      if (Date.now() - lastSent < REPORT_EVERY_MS) return;
      const previous = lastSent;
      lastSent = Date.now();
      try {
        await apiClient.reportAppVersion(installedApp());
      } catch {
        lastSent = previous; // offline or server down: try again next time the app is opened
      }
    }
    void report();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void report();
    });
    return () => sub.remove();
  }, [userId]);
}
