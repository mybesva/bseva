/**
 * B-Seva mobile config. app.json holds the base (Customer) config; this file applies the iOS variant.
 *
 *   BSEVA_APP unset / "customer" -> B-Seva         com.bseva.app     When-In-Use location only
 *   BSEVA_APP=pujari             -> B-Seva Pujari  com.bseva.pujari  Always location + "location" background mode
 *
 * BSEVA_IOS_BUNDLE_ID overrides the iOS bundle id (set by the eas.json profiles).
 *
 * BSEVA_QA=1 builds the QA copy of the chosen app for testers: same app, pointed at qa.b-seva.com, installable next
 * to the live app.
 *   BSEVA_QA=1                   -> B-Seva QA         com.bseva.app.qa
 *   BSEVA_QA=1 BSEVA_APP=pujari  -> B-Seva Pujari QA  com.bseva.pujari.qa
 * Differences from the live app: name, QA icon, Firebase app registration, URL scheme and app links (qa.b-seva.com
 * only).
 *
 * URL scheme: each app has its own (APP_SCHEMES below), so a scheme link such as the website's hand-back after a
 * Cashfree payment opens the app that started it: bseva (B-Seva), bsevapujari (B-Seva Pujari), bsevaqa (B-Seva QA),
 * bsevapujariqa (B-Seva Pujari QA). The Admin apps use bsevaadmin.
 *
 * Android is NOT selected here: android.package stays com.bseva.app and the Pujari Android app is the
 * Gradle flag -PbsevaApp=pujari (plugins/withBsevaAndroid.js + android-variants/); the QA copies add
 * -PbsevaQa=true. Use BSEVA_APP / BSEVA_QA for iOS builds only.
 */
import fs from "fs";
import path from "path";
import type { ConfigContext, ExpoConfig } from "expo/config";
import { withInfoPlist, type ConfigPlugin } from "expo/config-plugins";

type Variant = "customer" | "pujari";

/** Canonical website hosts (www.b-seva.com redirects, so it cannot carry app links). */
const APP_LINK_HOSTS = ["b-seva.com", "qa.b-seva.com"];
/** The QA apps open only QA links; qa.b-seva.com lists them in its apple-app-site-association. */
const QA_APP_LINK_HOSTS = ["qa.b-seva.com"];

/**
 * URL scheme of each live app; the QA copy adds "qa". The live customer app keeps "bseva", so existing links still
 * open it. Same names on Android (plugins/withBsevaAndroid.js) and at runtime (src/config/appVariant.ts APP_SCHEME).
 */
const APP_SCHEMES: Record<Variant, string> = { customer: "bseva", pujari: "bsevapujari" };

function readQa(): boolean {
  return /^(1|true|yes)$/i.test((process.env.BSEVA_QA || "").trim());
}

const PUJARI_LOCATION_ALWAYS =
  "B-Seva Pujari uses your location during the pre-Puja travel period, including when the app is in the background, so the customer can track your arrival.";
const PUJARI_LOCATION_WHEN_IN_USE =
  "B-Seva Pujari uses your location during the pre-Puja travel period so the customer can track your arrival.";

const IOS_BACKGROUND_MODES: Record<Variant, string[]> = {
  customer: ["remote-notification"],
  pujari: ["remote-notification", "location"],
};

function readVariant(): Variant {
  const raw = (process.env.BSEVA_APP || "").trim().toLowerCase();
  if (!raw || raw === "customer") return "customer";
  if (raw === "pujari") return "pujari";
  throw new Error(`Unknown BSEVA_APP=${raw}; use "pujari", or leave it unset for the customer app`);
}

/**
 * Pins UIBackgroundModes to what the variant uses. expo-task-manager's plugin always adds "fetch"
 * (unused), and expo-location adds "location" when background is enabled. Registered first in the
 * plugin list so its mod runs last.
 */
const withIosBackgroundModes: ConfigPlugin<string[]> = (config, modes) =>
  withInfoPlist(config, (cfg) => {
    cfg.modResults.UIBackgroundModes = [...modes];
    return cfg;
  });

function pluginName(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (Array.isArray(entry) && typeof entry[0] === "string") return entry[0];
  return undefined;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = readVariant();
  const base = config as ExpoConfig;
  const ios = { ...(base.ios || {}) };
  const infoPlist: Record<string, unknown> = { ...(ios.infoPlist || {}) };
  let plugins = [...(base.plugins || [])];
  let name = base.name;

  if (variant === "pujari") {
    name = "B-Seva Pujari";
    ios.bundleIdentifier = process.env.BSEVA_IOS_BUNDLE_ID?.trim() || "com.bseva.pujari";
    // 1024x1024 Pujari icon (same artwork as android-variants/pujari).
    ios.icon = "./assets/icon-pujari.png";
    infoPlist.CFBundleDisplayName = "B-Seva Pujari";
    infoPlist.NSLocationWhenInUseUsageDescription = PUJARI_LOCATION_WHEN_IN_USE;
    infoPlist.NSLocationAlwaysAndWhenInUseUsageDescription = PUJARI_LOCATION_ALWAYS;
    infoPlist.NSLocationAlwaysUsageDescription = PUJARI_LOCATION_ALWAYS;

    // The bundled GoogleService-Info.plist is registered for com.bseva.app only.
    const pujariPlist = "./GoogleService-Info.pujari.plist";
    if (fs.existsSync(path.join(__dirname, pujariPlist))) ios.googleServicesFile = pujariPlist;
    else delete ios.googleServicesFile;

    plugins = plugins.map((entry) =>
      pluginName(entry) === "expo-location"
        ? [
            "expo-location",
            {
              isAndroidBackgroundLocationEnabled: true,
              isIosBackgroundLocationEnabled: true,
              locationWhenInUsePermission: PUJARI_LOCATION_WHEN_IN_USE,
              locationAlwaysAndWhenInUsePermission: PUJARI_LOCATION_ALWAYS,
              locationAlwaysPermission: PUJARI_LOCATION_ALWAYS,
            },
          ]
        : entry,
    );
  } else {
    ios.bundleIdentifier = process.env.BSEVA_IOS_BUNDLE_ID?.trim() || ios.bundleIdentifier || "com.bseva.app";
    delete infoPlist.NSLocationAlwaysAndWhenInUseUsageDescription;
    delete infoPlist.NSLocationAlwaysUsageDescription;
  }

  const qa = readQa();
  if (qa) {
    // QA copy: own name, bundle id, icon and Firebase app; everything else identical to the live app.
    name = `${name} QA`;
    infoPlist.CFBundleDisplayName = name;
    ios.bundleIdentifier = process.env.BSEVA_IOS_BUNDLE_ID?.trim() || `${ios.bundleIdentifier}.qa`;
    ios.icon = variant === "pujari" ? "./assets/icon-pujari-qa.png" : "./assets/icon-qa.png";
    const qaPlist = variant === "pujari" ? "./GoogleService-Info.pujari-qa.plist" : "./GoogleService-Info.qa.plist";
    if (fs.existsSync(path.join(__dirname, qaPlist))) ios.googleServicesFile = qaPlist;
    else delete ios.googleServicesFile;
  }

  infoPlist.UIBackgroundModes = IOS_BACKGROUND_MODES[variant];
  ios.infoPlist = infoPlist;
  // Universal links: b-seva.com links (WhatsApp, email, SMS) open in the app instead of the website. Which paths
  // go to which app is set on the website (deploy/nginx/well-known*/apple-app-site-association).
  ios.associatedDomains = (qa ? QA_APP_LINK_HOSTS : APP_LINK_HOSTS).map((host) => `applinks:${host}`);
  // Own URL scheme: when several B-Seva apps shared "bseva", iOS opened an arbitrary one of them (e.g. the payment
  // hand-back went to B-Seva Pujari QA). On Android withBsevaAndroid.js sets it per Gradle variant instead.
  const scheme = `${APP_SCHEMES[variant]}${qa ? "qa" : ""}`;

  return {
    ...base,
    name,
    scheme,
    ios,
    plugins: [[withIosBackgroundModes, IOS_BACKGROUND_MODES[variant]], ...plugins] as ExpoConfig["plugins"],
    extra: { ...(base.extra || {}), bsevaApp: variant, bsevaQa: qa },
  };
};
