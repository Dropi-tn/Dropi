# Courier app (`@workspace/courier`)

Android app for Dropi couriers (#173, [ADR 0014](../../docs/adr/0014-courier-app-platform.md)): Expo SDK 58, React Native 0.88, TypeScript. It reuses `@workspace/api-client-react` (generated client), `@workspace/i18n` (catalogs `courier.*`, formatters, phone parsing) and nothing from `lib/ui` (web CSS; the palette is mirrored in `src/theme.ts`).

## What the shell does
- **Sign-in**: Firebase phone auth (`@react-native-firebase/auth`), 8-digit Tunisian number → SMS code. Then `POST /api/v1/me` (#129). The ID token and an App Check token (pilot builds: the debug provider with a registered token, ADR 0024; Play Integrity once on Play; the debug provider in dev builds and with the emulator) go to the API through `setAuthTokenGetter` / `setAppCheckTokenGetter`.
- **Gate** (`src/session.ts`): role `courier` (else "not a courier"), flag `courier_app` from `GET /api/v1/config` (else "not open yet"), 426 `app_version_unsupported` (update screen). The app sends `X-Dropi-Client: courier/<version>+<build>` (#181) through `setClientHeader`.
- **Today's jobs**: `GET /api/v1/courier/jobs` (#177), saved to SQLite (`expo-sqlite`, `src/jobs/cache.ts`). Offline, or with the API down, the last saved list is shown with an "offline: list from …" banner. The cache holds recipients' names, phones and landmarks for the courier's unfinished jobs: it is replaced on every fetch and deleted on sign-out ([retention register](../../docs/privacy/retention.md)).
- **Accessibility**: 48 dp targets (`src/theme.ts`), ink on paper and paper on green (WCAG AA pairs from `lib/ui`), TalkBack labels, French / Tunisian Arabic (right-to-left) / English from the phone's language.
- Not in the shell: status actions, offline queue (#174), proof photos (#178), location, and **over-the-air updates** (ADR 0014 §9: `expo-updates` with a channel per native version), which is deferred to its own issue; until then every fix ships as a new APK.
- Android Auto Backup is off (`allowBackup: false`), so the job cache never leaves the phone.

## Develop
Development builds only (not Expo Go: the Firebase modules are native). You need the Android SDK and JDK 17–25 (`ANDROID_HOME` set).
```bash
pnpm install --frozen-lockfile
cp ~/Downloads/google-services.json artifacts/courier/   # Firebase console → Project settings → Android app tn.dropi.courier (gitignored)
cd artifacts/courier
EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:5000 EXPO_PUBLIC_AUTH_EMULATOR=10.0.2.2:9099 pnpm run android   # emulators on the host
pnpm run typecheck && pnpm run test                      # Jest (jest-expo) + React Native Testing Library
```
- `EXPO_PUBLIC_API_BASE_URL`: the site serving `/api` (`https://dropi-tn.web.app`, or the Hosting emulator `http://10.0.2.2:5000` from the Android emulator).
- `EXPO_PUBLIC_AUTH_EMULATOR`: optional `host:port` of the Auth emulator; its test numbers and codes work without SMS (`curl -s http://127.0.0.1:9099/emulator/v1/projects/demo-dropi/verificationCodes`).
- Without a Firebase config, `node scripts/placeholder-google-services.mjs` writes a placeholder that compiles but can't sign in (what CI's debug build uses).
- Strings live in `lib/i18n/catalogs/*.json` under `courier.*`; `scripts/compile-catalogs.mjs` compiles them into `src/i18n/messages.*.ts` (gitignored) before `start`, `android`, `typecheck` and `test`.

## Builds and signing (decision for #173)
**Gradle on GitHub's runner, not EAS Build.** EAS's free tier is 30 Android builds a month with a queue, and anything above it is billed per build; it also needs an Expo account and a token in our secrets. A Gradle build on `ubuntu-24.04` uses Actions minutes we already have, and the upload key stays in a GitHub Environment. If build times become a problem, EAS can be revisited in its own PR.

[`.github/workflows/courier-android.yml`](../../.github/workflows/courier-android.yml):
- **Debug APK** on every PR touching the app, its libraries or the lockfile (placeholder Firebase config, no secrets). The APK is a workflow artifact (7 days).
- **Signed release** (AAB + APK): *Run workflow* on `main` with *release* ticked, in the GitHub Environment **`courier-release`**. `plugins/with-upload-signing.js` signs `release` with the upload key and makes Gradle fail when the key is missing (never a debug-signed release). The version code is the workflow run number.

`courier-release` Environment (repository admin; branch policy `main` only, required reviewer):
| Name | Kind | Value |
|---|---|---|
| `COURIER_API_BASE_URL` | variable | `https://dropi-tn.web.app` |
| `COURIER_GOOGLE_SERVICES_JSON` | variable | contents of `google-services.json` for `tn.dropi.courier` (identifies the app; not a secret, kept out of the repo) |
| `COURIER_UPLOAD_KEYSTORE_BASE64` | secret | `base64 -w0 upload.keystore` |
| `COURIER_UPLOAD_STORE_PASSWORD`, `COURIER_UPLOAD_KEY_ALIAS`, `COURIER_UPLOAD_KEY_PASSWORD` | secrets | the upload key's passwords and alias |
| `COURIER_APP_CHECK_DEBUG_TOKEN` | secret | pilot only (ADR 0024): a debug token registered in **App Check → Apps → Android app → Manage debug tokens**; empty means Play Integrity |

Create the upload key once, offline, and keep a copy in the team's password manager:
`keytool -genkeypair -v -keystore upload.keystore -alias upload -keyalg RSA -keysize 4096 -validity 10000`.
**Pilot distribution (free, ADR 0024): Firebase App Distribution.** Upload `app-release.apk` in **Firebase console → App Distribution → Android app → Releases** (or `firebase appdistribution:distribute app-release.apk --app <app id> --groups couriers` from Cloud Shell) to the tester group `couriers`; testers install from the invite email (allow installs from unknown sources). Add the upload key's SHA-256 to the Firebase Android app: phone sign-in on Android needs it. Later, on Play: opt in to Play App Signing, upload the AAB, add Play's app-signing SHA-256, switch App Check to Play Integrity (empty the debug-token secret). Owner steps: [firebase-deployment.md §3 E](../../docs/firebase-deployment.md#e-courier-android-app-173).
