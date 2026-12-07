/**
 * BSEVA_QA=1 builds the QA copy of the Admin app for internal testers: "B-Seva Admin QA",
 * com.bseva.admin.qa on iOS and Android, QA icon, installable next to the live app.
 * The API URL is not chosen here: EXPO_PUBLIC_API_URL is fixed at build time
 * (QA -> https://qa.b-seva.com, live -> https://b-seva.com).
 * Firebase: the QA copy uses GoogleService-Info.admin-qa.plist on iOS; google-services.json lists both
 * com.bseva.admin and com.bseva.admin.qa, so Android uses the same file for both.
 */
function readQa() {
  return /^(1|true|yes)$/i.test((process.env.BSEVA_QA || "").trim());
}

module.exports = ({ config }) => {
  if (!readQa()) return config;
  const name = "B-Seva Admin QA";
  const ios = { ...(config.ios || {}) };
  ios.bundleIdentifier = "com.bseva.admin.qa";
  ios.icon = "./assets/icon-qa.png";
  ios.infoPlist = { ...(ios.infoPlist || {}), CFBundleDisplayName: name };
  ios.googleServicesFile = "./GoogleService-Info.admin-qa.plist";
  const android = {
    ...(config.android || {}),
    package: "com.bseva.admin.qa",
    adaptiveIcon: { ...((config.android || {}).adaptiveIcon || {}), foregroundImage: "./assets/adaptive-icon-qa.png" },
  };
  return { ...config, name, icon: "./assets/icon-qa.png", ios, android, extra: { ...(config.extra || {}), bsevaQa: true } };
};
