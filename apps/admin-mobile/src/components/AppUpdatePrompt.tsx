import Constants from "expo-constants";
import { usePathname } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Image, Linking, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText, PrimaryButton } from "@/components/ui";
import { resolveApiBase } from "@/services/api";
import { useAppTheme } from "@/theme/ThemeContext";

// "Update available" banner and "Update required" screen. The server says which version is live in the store
// (found automatically) and the minimum an Admin set. Any failure shows nothing, so a server problem can never
// lock anyone out. The customer/pujari app keeps the same logic in apps/mobile/src/components/AppUpdatePrompt.tsx.

type Info = {
  app: string | null;
  enabled: boolean;
  latest_version: string | null;
  min_version: string | null;
  message?: string | null;
  store_url?: string;
  fallback_url?: string | null;
};

const RECHECK_MS = 6 * 60 * 60 * 1000; // when the app comes back to the foreground
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000; // "Later" on the banner
const SNOOZE_KEY = "bseva_update_snoozed";
const HOME_PATHS = ["/"];

function parts(v: string | null | undefined) {
  const m = String(v || "").match(/\d+(?:\.\d+)+/) || String(v || "").match(/\d+/);
  if (!m) return null;
  const p = m[0].split(".").map(Number);
  while (p.length < 3) p.push(0);
  return p;
}

/** -1, 0, 1 like a <=> b; unknown versions are equal so they never prompt. */
export function compareVersions(a: string | null | undefined, b: string | null | undefined) {
  const pa = parts(a);
  const pb = parts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// The Admin app has no expo-application; the build's own config carries its version and bundle id.
function installedVersion() {
  return String(Constants.expoConfig?.version || "");
}

function bundleId() {
  const cfg = Constants.expoConfig;
  return String((Platform.OS === "ios" ? cfg?.ios?.bundleIdentifier : cfg?.android?.package) || "");
}

async function openStore(info: Info) {
  if (!info.store_url) return;
  try {
    await Linking.openURL(info.store_url);
  } catch {
    // TestFlight not installed: open TestFlight's App Store page instead.
    if (info.fallback_url) await Linking.openURL(info.fallback_url).catch(() => undefined);
  }
}

export function AppUpdatePrompt() {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const [info, setInfo] = useState<Info | null>(null);
  const [snoozedUntil, setSnoozedUntil] = useState<number>(0);
  const lastCheck = useRef(0);

  const check = useCallback(async () => {
    lastCheck.current = Date.now();
    try {
      const bundle = bundleId();
      const url = `${resolveApiBase()}/api/v1/app-version?bundle_id=${encodeURIComponent(bundle)}&platform=${Platform.OS}`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      setInfo((await res.json()) as Info);
    } catch {
      // offline or server down: no prompt
    }
  }, []);

  useEffect(() => {
    void SecureStore.getItemAsync(SNOOZE_KEY)
      .then((v) => setSnoozedUntil(Number(v) || 0))
      .catch(() => undefined);
    void check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && Date.now() - lastCheck.current > RECHECK_MS) void check();
    });
    return () => sub.remove();
  }, [check]);

  if (!info?.enabled) return null;
  const current = installedVersion();
  const mustUpdate = !!info.min_version && compareVersions(current, info.min_version) < 0;
  const canUpdate = !!info.latest_version && compareVersions(current, info.latest_version) < 0;

  if (mustUpdate) {
    return (
      <Modal visible animationType="fade" onRequestClose={() => undefined} testID="update-required">
        <View style={[styles.force, { backgroundColor: colors.background, paddingTop: insets.top + 40, paddingBottom: insets.bottom + 24 }]}>
          <Image source={require("../../assets/logo-mark.png")} style={styles.logo} resizeMode="contain" />
          <View style={[styles.pill, { backgroundColor: colors.secondary }]}>
            <AppText variant="small" style={{ color: colors.primary, fontWeight: "700" }}>
              Update required
            </AppText>
          </View>
          <AppText variant="h2" style={{ textAlign: "center", marginTop: 12 }}>
            Please update the app
          </AppText>
          <AppText color={colors.mutedForeground} style={{ textAlign: "center", marginTop: 8 }}>
            {info.message || "This version is no longer supported. Update to continue. Your bookings and account are safe."}
          </AppText>
          <View style={{ flex: 1 }} />
          <View style={{ alignSelf: "stretch" }}>
            <PrimaryButton title="Update now" onPress={() => void openStore(info)} />
          </View>
          <AppText variant="small" color={colors.mutedForeground} style={{ textAlign: "center", marginTop: 10 }}>
            Your version {current} · Required {info.min_version}
          </AppText>
        </View>
      </Modal>
    );
  }

  const onHome = HOME_PATHS.includes(pathname);
  if (!canUpdate || !onHome || Date.now() < snoozedUntil) return null;
  return (
    <View
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, { justifyContent: "flex-end", paddingBottom: insets.bottom + 76, paddingHorizontal: 12 }]}
    >
      <View style={[styles.banner, { backgroundColor: colors.navy }]} testID="update-available">
        <View style={{ flex: 1 }}>
          <AppText style={{ color: "#FFFFFF", fontWeight: "700" }}>New version available</AppText>
          <AppText variant="small" style={{ color: "#FFFFFFCC", marginTop: 2 }}>
            {info.message || `Update to ${info.latest_version} for the latest features and fixes.`}
          </AppText>
        </View>
        <Pressable
          onPress={() => void openStore(info)}
          style={[styles.update, { backgroundColor: colors.primary }]}
          accessibilityRole="button"
          accessibilityLabel="Update the app"
        >
          <AppText style={{ color: "#FFFFFF", fontWeight: "700" }}>Update</AppText>
        </Pressable>
        <Pressable
          onPress={() => {
            const until = Date.now() + SNOOZE_MS;
            setSnoozedUntil(until);
            void SecureStore.setItemAsync(SNOOZE_KEY, String(until)).catch(() => undefined);
          }}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Remind me later"
          style={styles.close}
        >
          <AppText style={{ color: "#FFFFFF", fontSize: 18 }}>✕</AppText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  force: { flex: 1, alignItems: "center", paddingHorizontal: 28 },
  logo: { width: 96, height: 96 },
  pill: { marginTop: 24, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 16,
    paddingVertical: 12,
    paddingLeft: 14,
    paddingRight: 10,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  update: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999 },
  close: { paddingHorizontal: 4 },
});
