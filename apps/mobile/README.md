# BSeva mobile (Customer + Pujari)

One Expo app for Customer and Pujari. Admin/Super Admin use `apps/admin-mobile`.

Role after login always comes from `GET /api/v1/auth/me`. There is no client-side role switch.

## Run (Expo Go)

```bash
cd apps/mobile
cp .env.example .env
# set EXPO_PUBLIC_API_URL if FastAPI is not on localhost:8000
pnpm install
pnpm start
```

On Android 15+ emulators you may see a **16 KB page size** warning from Expo Go. Tap **OK** or **Don't Show Again**. The app still runs.

This project is on **Expo SDK 53** (16 KB-aligned native builds). Use the Expo Go build for SDK 53 from https://expo.dev/go — the Play Store Expo Go may be a newer SDK.

A production APK (`eas build --profile preview`) does not include Expo Go’s extra libraries (Skia, ML Kit, Crashlytics) and is the path that actually satisfies 16 KB page size.

A physical phone cannot reach `localhost`. Use your computer LAN IP (`http://192.168.x.x:8000`) for local API testing, or the deployed HTTPS origin for an APK.

Session tokens are stored in Expo SecureStore (`bseva_token`). Role after login always comes from `GET /api/v1/auth/me`.

## Android APK (no Expo account)

Expo login is **only** for Expo’s cloud builders (`eas build` without `--local`). A local Gradle APK does not need an Expo account.

```bash
cd apps/mobile
EXPO_PUBLIC_API_URL=https://bseva.vercel.app pnpm android:local
```

That installs `com.bseva.app` on the emulator (native BSeva, not Expo Go), so the Expo Go 16 KB dialog should not appear.

Standalone release APK (talks to production `https://bseva.vercel.app`; no Metro, no Expo Go):

```bash
cd apps/mobile
pnpm apk:local
# output: android/app/build/outputs/apk/release/app-release.apk
```

`EXPO_PUBLIC_API_URL` defaults to `https://bseva.vercel.app`. Override only if you need a different origin.

## Cloud EAS (optional)

Needs a free [expo.dev](https://expo.dev/signup) account. Browser login (`eas login`) can 400; use email/password: `npx eas-cli@latest login --no-browser`.

```bash
npx eas-cli@latest build --platform android --profile preview
```

## App links (website links open the app)

Links to `b-seva.com` and `qa.b-seva.com` (WhatsApp "View booking", emails) open the installed app instead of the
website. Paths: customer app `/my-bookings`, `/booking/<id>`, `/customer/...`, puja pages `/services`, `/services/<slug>`,
`/book/<slug>` and `/astrology` (promotion links); pujari app `/pujari/...`.

- Website: `deploy/nginx/well-known/` is served at `/.well-known/apple-app-site-association` and
  `/.well-known/assetlinks.json` on both hosts.
- iOS: `app.config.ts` adds the Associated Domains entitlement (`applinks:b-seva.com`, `applinks:qa.b-seva.com`).
  The App IDs `com.bseva.app` and `com.bseva.pujari` need the Associated Domains capability (EAS enables it on
  build when it manages the credentials).
- Android: release builds only, from `android-variants/<app>/AndroidManifest.xml`. `assetlinks.json` lists the
  upload-key SHA-256 of each app (APKs built and signed locally). For builds installed from Google Play, also add
  the **app signing key** SHA-256 from Play Console > Test and release > App integrity.
- In the app, `app/+native-intent.tsx` maps the URL to the screen.

Only builds made after this change open links; installed older builds keep opening the website.

## URL schemes

Each app registers its own URL scheme, so a scheme link opens the right app (the website hands back to the app
after a Cashfree payment with `<scheme>://payment-return?...`): `bseva` (B-Seva), `bsevapujari` (B-Seva Pujari),
`bsevaqa` (B-Seva QA), `bsevapujariqa` (B-Seva Pujari QA); the Admin apps use `bsevaadmin`. iOS takes it from
`app.config.ts`; Android from the Gradle flags (`plugins/withBsevaAndroid.js`), so `expo config` shows the iOS value.
The app tells the website its scheme at runtime (`APP_SCHEME` in `src/config/appVariant.ts`), and the website opens
only these schemes (`bseva-export/client/src/lib/appReturn.ts`).

## QA apps (B-Seva QA, B-Seva Pujari QA)

Testers use separate QA copies of the apps, so they can keep the live apps installed next to them. A QA app is the
same app with its own id, name and icon, always pointed at **qa.b-seva.com** (`IS_QA_APP` in
`src/config/appVariant.ts` forces the QA API and website whatever the build sets).

| | Customer | Pujari |
|---|---|---|
| Name | B-Seva QA | B-Seva Pujari QA |
| App id (Android and iOS) | `com.bseva.app.qa` | `com.bseva.pujari.qa` |
| Icon | `assets/icon-qa.png`, `android-variants/customer-qa/` | `assets/icon-pujari-qa.png`, `android-variants/pujari-qa/` |
| Firebase (project b-seva-61ab7) | `google-services.json`, `GoogleService-Info.qa.plist` | `google-services.json`, `GoogleService-Info.pujari-qa.plist` |
| App links | qa.b-seva.com only (`deploy/nginx/well-known-qa`) | qa.b-seva.com only |
| URL scheme | `bsevaqa` | `bsevapujariqa` |
| Store | Play Console internal testing, TestFlight | Play Console internal testing, TestFlight |

Build them from `develop`:

```bash
# Android (signed with the same upload keys as the live apps, ~/bseva-keys)
EXPO_PUBLIC_API_URL=https://qa.b-seva.com npx expo prebuild --platform android --clean
cd android && ./gradlew bundleRelease -PbsevaQa=true                      # B-Seva QA
cd android && ./gradlew bundleRelease -PbsevaQa=true -PbsevaApp=pujari    # B-Seva Pujari QA

# iOS
BSEVA_QA=1 EXPO_PUBLIC_API_URL=https://qa.b-seva.com npx expo prebuild --platform ios --clean                   # B-Seva QA
BSEVA_QA=1 BSEVA_APP=pujari EXPO_PUBLIC_API_URL=https://qa.b-seva.com npx expo prebuild --platform ios --clean  # B-Seva Pujari QA
```

iPhone push to the QA apps comes from the QA server's APNs settings (`DEFAULT_TOPICS` in
`backend/app/services/apns_push.py` includes the QA ids). Android push needs the QA server to have Firebase Admin
credentials for project b-seva-61ab7.
