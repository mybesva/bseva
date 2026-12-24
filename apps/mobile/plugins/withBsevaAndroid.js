/**
 * Re-applies B-Seva's Android build setup, because android/ is generated and not in git.
 *
 * Both apps get release signing from ~/bseva-keys/<keyName>.properties.
 * With `variants: true` this project also builds two apps from one codebase:
 *   (no flag)         -> com.bseva.app     customer app, no background location
 *   -PbsevaApp=pujari -> com.bseva.pujari  name and icon from android-variants/pujari/res
 * Adding -PbsevaQa=true builds the QA copy of either app (com.bseva.app.qa / com.bseva.pujari.qa): own name, QA icon
 * and qa.b-seva.com app links from android-variants/<app>-qa/, same upload key as the live app.
 * Each of the four apps also gets its own URL scheme (bseva, bsevapujari, bsevaqa, bsevapujariqa; see VARIANT_SCHEME).
 */
const fs = require("fs");
const path = require("path");
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
  withMainActivity,
  withProjectBuildGradle,
} = require("expo/config-plugins");

function replaceOrThrow(source, from, to) {
  if (!source.includes(from)) {
    throw new Error(`withBsevaAndroid: expected to find in build.gradle: ${from}`);
  }
  return source.replace(from, to);
}

const SIGNING_DEBUG = `    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
`;

const SIGNING_RELEASE = `        if (bsevaKeyProps.exists()) {
            def keys = new Properties()
            bsevaKeyProps.withInputStream { keys.load(it) }
            release {
                storeFile file(keys['storeFile'])
                storePassword keys['storePassword']
                keyAlias keys['keyAlias']
                keyPassword keys['keyPassword']
            }
        }
`;

const RELEASE_DEBUG_KEY = `            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
`;

const RELEASE_UPLOAD_KEY = `            // Upload key from ~/bseva-keys; Play rejects bundles that fall back to the debug key.
            signingConfig bsevaKeyProps.exists() ? signingConfigs.release : signingConfigs.debug
`;

const VARIANT_SETUP = `/**
 * B-Seva app variant, chosen at build time. Same JS code for both apps:
 *   (no flag)         -> com.bseva.app    B-Seva customer app
 *   -PbsevaApp=pujari -> com.bseva.pujari B-Seva Pujari (name + icon from src/variants/pujari/res)
 *   -PbsevaQa=true    -> the QA copy of the app above (.qa id, name + icon + links from src/variants/<app>-qa)
 */
def bsevaApp = (findProperty('bsevaApp') ?: '').toString().trim()
def bsevaQa = (findProperty('bsevaQa') ?: 'false').toString().trim().toBoolean()
def bsevaAppIds = [pujari: 'com.bseva.pujari']
if (bsevaApp && !bsevaAppIds.containsKey(bsevaApp)) {
    throw new GradleException("Unknown -PbsevaApp=\${bsevaApp}; use pujari, or no flag for the customer app")
}
def bsevaApplicationId = (bsevaAppIds[bsevaApp] ?: 'com.bseva.app') + (bsevaQa ? '.qa' : '')
def bsevaVariantDir = bsevaQa ? "\${bsevaApp ?: 'customer'}-qa" : bsevaApp
def bsevaKeyProps = new File(System.getProperty('user.home'), "bseva-keys/\${bsevaApp ?: 'customer'}.properties")

`;

const VARIANT_SOURCES = `    if (bsevaVariantDir) {
        sourceSets {
            debug.res.srcDirs += "src/variants/\${bsevaVariantDir}/res"
            release.res.srcDirs += "src/variants/\${bsevaVariantDir}/res"
            release.manifest.srcFile "src/variants/\${bsevaVariantDir}/AndroidManifest.xml"
        }
    } else {
        sourceSets {
            release.manifest.srcFile "src/variants/customer/AndroidManifest.xml"
        }
    }
    defaultConfig {
`;

const FIREBASE_GUARD = `// Firebase config must list this package id. Until an app is added in the Firebase console
// (and google-services.json re-downloaded), build it without Firebase: push notifications are off.
if (file('google-services.json').text.contains("\\"\${bsevaApplicationId}\\"")) {
    apply plugin: 'com.google.gms.google-services'
} else {
    logger.warn("B-Seva: \${bsevaApplicationId} is not in google-services.json, building without Firebase (no push).")
}`;

// Each app registers its own URL scheme. When all four shared "bseva", a bseva:// link (the website's hand-back after
// a payment) made Android ask which B-Seva app to open. The scheme intent filter that Expo adds from `scheme` gets the
// placeholder below, filled per Gradle variant. Same names as APP_SCHEMES in app.config.ts (iOS).
const APP_SCHEMES = ["bseva", "bsevapujari", "bsevaqa", "bsevapujariqa"];
const SCHEME_PLACEHOLDER = "${bsevaScheme}";

const VARIANT_SCHEME = `// Own URL scheme per app, used by AndroidManifest android:scheme="\${bsevaScheme}":
// bseva (B-Seva), bsevapujari (B-Seva Pujari), bsevaqa (B-Seva QA), bsevapujariqa (B-Seva Pujari QA).
def bsevaScheme = (bsevaApp == 'pujari' ? 'bsevapujari' : 'bseva') + (bsevaQa ? 'qa' : '')

`;

// Cashfree's kit uses androidx.browser 1.10.0, which needs Android Gradle plugin 8.9.1; Expo 53 / RN 0.79 bring 8.8.2.
// Forcing an older androidx.browser builds, but the app then crashes when the payment page opens. Remove with a newer Expo.
const AGP_CLASSPATH = "classpath('com.android.tools.build:gradle')";
const AGP_CLASSPATH_PINNED = "classpath('com.android.tools.build:gradle:8.9.1')";

const SCHEME_APPLICATION_ID = "        applicationId bsevaApplicationId\n";

const IME_IMPORTS = `import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
`;

// Android 15+ draws edge to edge, so adjustResize no longer shrinks the app for the keyboard.
const IME_PADDING = `
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      ViewCompat.setOnApplyWindowInsetsListener(findViewById<View>(android.R.id.content)) { view, insets ->
        view.setPadding(0, 0, 0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
        insets
      }
    }
`;

function editMainActivity(source) {
  if (source.includes("WindowInsetsCompat")) return source;
  const onCreate = /(super\.onCreate\([^)]*\)\n)/;
  if (!onCreate.test(source)) throw new Error("withBsevaAndroid: expected super.onCreate in MainActivity");
  return source
    .replace("import android.os.Build\n", `import android.os.Build\n${IME_IMPORTS}`)
    .replace(onCreate, `$1${IME_PADDING}`);
}

function addVariantScheme(source) {
  if (source.includes("bsevaScheme")) return source;
  const out = replaceOrThrow(source, "android {\n", `${VARIANT_SCHEME}android {\n`);
  return replaceOrThrow(
    out,
    SCHEME_APPLICATION_ID,
    `${SCHEME_APPLICATION_ID}        manifestPlaceholders["bsevaScheme"] = bsevaScheme\n`,
  );
}

/** The scheme intent filter (Expo adds it from `scheme`) uses the per-variant ${bsevaScheme} instead of "bseva". */
function setVariantScheme(manifest, configScheme) {
  const ours = new Set([...APP_SCHEMES, SCHEME_PLACEHOLDER, ...[].concat(configScheme || [])]);
  const isOurs = (data) => ours.has(data?.$?.["android:scheme"]) && !data.$["android:host"];
  let found = false;
  for (const application of manifest.manifest.application || []) {
    for (const activity of application.activity || []) {
      for (const filter of activity["intent-filter"] || []) {
        if (!(filter.data || []).some(isOurs)) continue;
        filter.data = [...filter.data.filter((data) => !isOurs(data)), { $: { "android:scheme": SCHEME_PLACEHOLDER } }];
        found = true;
      }
    }
  }
  if (!found) throw new Error("withBsevaAndroid: expected the app's URL scheme intent filter in AndroidManifest.xml");
  return manifest;
}

function editBuildGradle(source, { keyName, variants }) {
  if (source.includes("bsevaKeyProps")) return variants ? addVariantScheme(source) : source;
  let out = replaceOrThrow(source, SIGNING_DEBUG, SIGNING_DEBUG + SIGNING_RELEASE);
  out = replaceOrThrow(out, RELEASE_DEBUG_KEY, RELEASE_UPLOAD_KEY);
  if (!variants) {
    return replaceOrThrow(
      out,
      "android {\n",
      `def bsevaKeyProps = new File(System.getProperty('user.home'), 'bseva-keys/${keyName}.properties')\n\nandroid {\n`,
    );
  }
  out = replaceOrThrow(out, "android {\n", `${VARIANT_SETUP}android {\n`);
  out = replaceOrThrow(out, "    defaultConfig {\n", VARIANT_SOURCES);
  out = replaceOrThrow(out, "applicationId 'com.bseva.app'", "applicationId bsevaApplicationId");
  out = replaceOrThrow(out, "apply plugin: 'com.google.gms.google-services'", FIREBASE_GUARD);
  return addVariantScheme(out);
}

module.exports = function withBsevaAndroid(config, { keyName, variants = false }) {
  config = withAppBuildGradle(config, (cfg) => {
    cfg.modResults.contents = editBuildGradle(cfg.modResults.contents, { keyName, variants });
    return cfg;
  });

  config = withMainActivity(config, (cfg) => {
    cfg.modResults.contents = editMainActivity(cfg.modResults.contents);
    return cfg;
  });

  // The default 2 GB heap runs out while building all four architectures.
  config = withGradleProperties(config, (cfg) => {
    const jvmArgs = cfg.modResults.find((item) => item.type === "property" && item.key === "org.gradle.jvmargs");
    if (jvmArgs) jvmArgs.value = "-Xmx4096m -XX:MaxMetaspaceSize=1024m";
    return cfg;
  });

  if (variants) {
    config = withProjectBuildGradle(config, (cfg) => {
      if (!cfg.modResults.contents.includes(AGP_CLASSPATH_PINNED)) {
        if (!cfg.modResults.contents.includes(AGP_CLASSPATH)) {
          throw new Error("withBsevaAndroid: Android Gradle plugin classpath not found in android/build.gradle");
        }
        cfg.modResults.contents = cfg.modResults.contents.replace(AGP_CLASSPATH, AGP_CLASSPATH_PINNED);
      }
      return cfg;
    });

    config = withAndroidManifest(config, (cfg) => {
      cfg.modResults = setVariantScheme(cfg.modResults, cfg.scheme);
      return cfg;
    });

    config = withDangerousMod(config, [
      "android",
      (cfg) => {
        const from = path.join(cfg.modRequest.projectRoot, "android-variants");
        const to = path.join(cfg.modRequest.platformProjectRoot, "app/src/variants");
        fs.cpSync(from, to, { recursive: true });
        return cfg;
      },
    ]);
  }
  return config;
};
