import { isAdminRole, isCustomerRole, isPujariRole } from "@bseva/config";
import * as Application from "expo-application";

/**
 * Which B-Seva app this binary is. Decided at runtime from the native bundle id, so one JS bundle
 * (and one Metro server in development) serves every variant.
 *
 * - `com.bseva.app`      → "customer"  (B-Seva, the existing store app, now customers only)
 * - `com.bseva.customer` → "customer"  (older test builds)
 * - `com.bseva.pujari`   → "pujari"    (B-Seva Pujari, the new app)
 * - `com.bseva.app.qa` / `com.bseva.pujari.qa` → the same apps, QA copies (B-Seva QA, B-Seva Pujari QA)
 * - anything else (e.g. Expo Go) → "combined": both roles, for development.
 */
export type AppVariant = "combined" | "customer" | "pujari";

const BUNDLE_VARIANTS: Record<string, AppVariant> = {
  "com.bseva.app": "customer",
  "com.bseva.customer": "customer",
  "com.bseva.pujari": "pujari",
  "com.bseva.app.qa": "customer",
  "com.bseva.pujari.qa": "pujari",
};

export const APP_VARIANT: AppVariant = BUNDLE_VARIANTS[Application.applicationId ?? ""] ?? "combined";

/** QA copies of the apps (B-Seva QA, B-Seva Pujari QA) always use the QA environment, whatever the build set. */
export const IS_QA_APP = /\.qa$/.test(Application.applicationId ?? "");
export const QA_ORIGIN = "https://qa.b-seva.com";

/**
 * URL scheme this app registers (each B-Seva app has its own, see app.config.ts and plugins/withBsevaAndroid.js).
 * Read from the bundle id like APP_VARIANT: on Android one native build config serves every app, so the scheme in
 * the bundled Expo config is not the one the app actually registers.
 */
const BUNDLE_SCHEMES: Record<string, string> = {
  "com.bseva.app": "bseva",
  "com.bseva.customer": "bseva",
  "com.bseva.pujari": "bsevapujari",
  "com.bseva.app.qa": "bsevaqa",
  "com.bseva.pujari.qa": "bsevapujariqa",
};

export const APP_SCHEME: string = BUNDLE_SCHEMES[Application.applicationId ?? ""] ?? "bseva";

export const isCustomerApp = APP_VARIANT === "customer";
export const isPujariApp = APP_VARIANT === "pujari";
export const isSingleRoleApp = APP_VARIANT !== "combined";

/** The only role this app signs in, or undefined for the combined app. */
export const variantRole: "customer" | "pujari" | undefined = isSingleRoleApp
  ? (APP_VARIANT as "customer" | "pujari")
  : undefined;

/** True when this signed-in role belongs in this app. Admin roles stay on the combined app only. */
export function roleAllowedInApp(role: string): boolean {
  if (APP_VARIANT === "combined") return true;
  if (APP_VARIANT === "customer") return isCustomerRole(role);
  return isPujariRole(role) && !isAdminRole(role);
}

/** Translation key explaining which app the user should use instead. */
export function wrongAppMessageKey(role: string): string {
  if (isPujariRole(role)) return "mw.wrongAppPujari";
  if (isCustomerRole(role)) return "mw.wrongAppCustomer";
  return "mw.wrongAppOther";
}
