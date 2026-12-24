import * as Application from "expo-application";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { apiClient } from "@/services/api";

const REPORT_EVERY_MS = 6 * 60 * 60 * 1000;

function installedApp() {
  return {
    bundle_id: Application.applicationId || "",
    platform: Platform.OS,
    version: Application.nativeApplicationVersion || "",
    build: Application.nativeBuildVersion,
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
