# Courier app (`@workspace/courier`)

Android app for Dropi couriers (#173, [ADR 0014](../../docs/adr/0014-courier-app-platform.md)): Expo SDK 58, React Native 0.88, TypeScript. It reuses `@workspace/api-client-react` (generated client), `@workspace/i18n` (catalogs `courier.*`, formatters, phone parsing) and nothing from `lib/ui` (web CSS; the palette is mirrored in `src/theme.ts`).

## What the shell does

- **Sign-in**: Firebase phone auth (`@react-native-firebase/auth`), 8-digit Tunisian number → SMS code. Then `POST /api/v1/me` (#129). The ID token and an App Check token (pilot builds: the debug provider with a registered token, ADR 0024; Play Integrity once on Play; the debug provider in dev builds and with the emulator) go to the API through `setAuthTokenGetter` / `setAppCheckTokenGetter`.
- **Phone verification**: Firebase checks the app with Play Integrity, which rejects builds not installed from Google Play (`17028 Invalid app info in play_integrity_token`). Dev and pilot builds (App Distribution, ADR 0024) force Firebase's reCAPTCHA page instead (`fromPlay()` in `src/firebase.ts`, #445). Firebase needs the SHA-1/SHA-256 of every signing key on the Android app `tn.dropi.courier` (debug key for local builds, the release key for pilot builds) and the Play Integrity API enabled in the project.
- **Gate** (`src/session.ts`): role `courier` (else "not a courier"), flag `courier_app` from `GET /api/v1/config` (else "not open yet"), 426 `app_version_unsupported` (update screen). The app sends `X-Dropi-Client: courier/<version>+<build>` (#181) through `setClientHeader`.
- **Today's jobs**: `GET /api/v1/courier/jobs` (#177), saved to SQLite (`expo-sqlite`, `src/jobs/cache.ts`). Offline, or with the API down, the last saved list is shown with an "offline: list from …" banner. The cache holds recipients' names, phones and landmarks for the courier's unfinished jobs: it is replaced on every fetch and deleted on sign-out ([retention register](../../docs/privacy/retention.md)).
- **Screens (UX pass)**: one list and one job view, no navigation library (local state in `JobsScreen`; Android's back button closes the job).
  - **Today's jobs** (`src/screens/JobsScreen.tsx`): the shift first (status pill and one Start/End toggle), then the offline banner, the "waiting to be sent" banner with **Send now**, and refused actions. Jobs are grouped by what comes next: _To pick up_, _To deliver_, _Retry or return_, _Finished_ (`groupJobs` in `src/jobs/logic.ts`). A card shows the code, status, next action, the stop's area only (`areaOf`: no street or landmark), the slot and the next amount to collect, as the server sent it (`amountsFor`). An empty list says what to do ("No jobs yet: stay on shift").
  - **A job** (`src/screens/JobDetail.tsx`): the amount to collect in large type on lime, whom to ask for (name, phone), the full address, slot, code requirement and attempts made, and the next move as one big button at the bottom (thumb reach); other moves above it, _Couldn't deliver_ and _Returned_ in coral. Delivered always takes a second step (code / cash / "confirm only once the recipient has the parcel"), a failed attempt asks for the reason, a return asks to confirm; picking up and setting off stay one tap (the queue shows them at once). After Delivered or Returned the list comes back. Refusals of this job's actions show on it too, with the existing reason messages (`src/screens/Conflict.tsx`).
  - **Visual system**: `src/theme.ts` (palette, `space`, `radius`, `type`, `TOUCH` 48 dp / `TOUCH_LARGE` 60 dp) and `src/ui.tsx` (`Button` primary / secondary / danger / quiet and `size="large"`, `Card`, `StatusPill` + `statusTone`, `Banner`, `EmptyState`). No icon set: text labels only. Calling the recipient from the app is not wired yet.
- **Accessibility**: 48 dp targets (`src/theme.ts`), ink on paper and paper on green (WCAG AA pairs from `lib/ui`), TalkBack labels, French / Tunisian Arabic (right-to-left) / English from the phone's language.
- **Actions and the offline queue (#174)**: see below.
- Not yet: proof photos (#178), cash collection per job (#180), location, and **over-the-air updates** (ADR 0014 §9: `expo-updates` with a channel per native version), which is deferred to its own issue; until then every fix ships as a new APK.
- Android Auto Backup is off (`allowBackup: false`), so the job cache never leaves the phone.

## Actions and the offline queue (#174)

Start or end the shift, and move a job (picked up, on the way, delivered with the recipient's code, couldn't deliver with a reason, returned). Every action is **stored on the phone first** (`src/queue/`, SQLite table `action_queue`) with its own `Idempotency-Key`, shows on the job at once ("waiting to be sent"), and is sent **in order** when possible: as soon as it is recorded, when the network comes back (NetInfo), when the app returns to the foreground, after a backoff (5 s, 10 s … 5 min), or with **Send now**.

- A network error or a 5xx keeps the action and its order; a send cut off by a crash is resent with the same key, and the API answers from its stored response (#145), so nothing is recorded twice.
- A refusal (wrong code with the tries left, locked code, not on shift, job changed or no longer yours) becomes a **conflict** card with the reason; the rest of the queue goes on. The courier fixes it (e.g. asks for the code again) and acts again, which is a new action with a new key; **Got it, remove** dismisses the card.
- Signing out with unsent actions asks first: they are lost. Nothing is cleared while Firebase is still restoring the session at start-up.
- Replays are never refused by the minimum-version check (requests with an `Idempotency-Key` are exempt, #181).
- **Cash (#451, API #180)**, only while `courierCash` is on in `GET /v1/config` (kept with the cached jobs, so it still shows offline): confirming the delivery of a cash-on-delivery job also asks for the cash collected, prefilled with the amount due (a different amount is allowed and flagged). The collection is queued right after the delivery, so it is sent once the order is delivered. **Today's cash** → **Declare the handover** queues the day's count (never prefilled) for a second person to confirm in the console. If ops turn cash off meanwhile (503 `cash_disabled`), the action becomes a conflict instead of retrying forever.
- Strings: no ICU `plural` in `courier.*` (Hermes has no `Intl.PluralRules`; a test guards it).

**Courier guide.** _Waiting to be sent_: Dropi hasn't received it yet; keep working, it goes when the phone has a connection (or tap **Send now**). _Not accepted_: read the reason, do what it says (start your shift, ask the recipient for the code again, refresh), then dismiss it. Don't sign out while actions are waiting.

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

### One command on a local emulator (GPU)

`scripts/emulator.sh` runs the whole local stack and checks it (local testing; no Play Store needed):

```bash
artifacts/courier/scripts/emulator.sh               # emulator on the GPU + API :8787 + Metro :8081 + install, open, unit tests, smoke test
artifacts/courier/scripts/emulator.sh --test-codes  # sign in through the Auth emulator instead of a real SMS
artifacts/courier/scripts/emulator.sh link          # after the first sign-in: courier jobs and demo data for that account
artifacts/courier/scripts/emulator.sh check         # smoke test again (API, Metro, app alive, no crash, screenshot)
artifacts/courier/scripts/emulator.sh down          # stop what it started
```

- It reuses an emulator, API or Metro that is already running, and builds the debug APK only when it is missing (`--build` to rebuild after native changes, with a JDK 17 from `JAVA_HOME` or `~/.jdks`).
- The database defaults to the local throwaway Postgres (`DATABASE_URL`, default `…localhost:55432/dropi_local`); the script refuses a Neon URL. It migrates it before starting the API.
- GPU: `-gpu host -feature -Vulkan`, with `QT_QPA_PLATFORM=xcb` (the emulator crashes under Wayland otherwise). Override with `EMULATOR_GPU_FLAGS`, and the image with `AVD`.
- Logs, PIDs, screenshots and emulator core dumps go to `~/.cache/dropi-courier-emulator`, never the repository.
- Real SMS sign-in needs `android/app/google-services.json` and a debug keystore whose SHA is registered on the Firebase Android app; with neither, use `--test-codes`.

## Builds and signing (decision for #173)

**Gradle on GitHub's runner, not EAS Build.** EAS's free tier is 30 Android builds a month with a queue, and anything above it is billed per build; it also needs an Expo account and a token in our secrets. A Gradle build on `ubuntu-24.04` uses Actions minutes we already have, and the upload key stays in a GitHub Environment. If build times become a problem, EAS can be revisited in its own PR.

[`.github/workflows/courier-android.yml`](../../.github/workflows/courier-android.yml):

- **Debug APK** on every PR touching the app, its libraries or the lockfile (placeholder Firebase config, no secrets). The APK is a workflow artifact (7 days).
- **Signed release** (AAB + APK): _Run workflow_ on `main` with _release_ ticked, in the GitHub Environment **`courier-release`**. `plugins/with-upload-signing.js` signs `release` with the upload key and makes Gradle fail when the key is missing (never a debug-signed release). The version code is the workflow run number.

`courier-release` Environment (repository admin; branch policy `main` only, required reviewer):

| Name                                                                                       | Kind     | Value                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `COURIER_API_BASE_URL`                                                                     | variable | `https://dropi-tn.web.app`                                                                                                              |
| `COURIER_GOOGLE_SERVICES_JSON`                                                             | variable | contents of `google-services.json` for `tn.dropi.courier` (identifies the app; not a secret, kept out of the repo)                      |
| `COURIER_UPLOAD_KEYSTORE_BASE64`                                                           | secret   | `base64 -w0 upload.keystore`                                                                                                            |
| `COURIER_UPLOAD_STORE_PASSWORD`, `COURIER_UPLOAD_KEY_ALIAS`, `COURIER_UPLOAD_KEY_PASSWORD` | secrets  | the upload key's passwords and alias                                                                                                    |
| `COURIER_APP_CHECK_DEBUG_TOKEN`                                                            | secret   | pilot only (ADR 0024): a debug token registered in **App Check → Apps → Android app → Manage debug tokens**; empty means Play Integrity |

Create the upload key once, offline, and keep a copy in the team's password manager:
`keytool -genkeypair -v -keystore upload.keystore -alias upload -keyalg RSA -keysize 4096 -validity 10000`.
**Pilot distribution (free, ADR 0024): Firebase App Distribution.** Upload `app-release.apk` in **Firebase console → App Distribution → Android app → Releases** (or `firebase appdistribution:distribute app-release.apk --app <app id> --groups couriers` from Cloud Shell) to the tester group `couriers`; testers install from the invite email (allow installs from unknown sources). Add the upload key's SHA-256 to the Firebase Android app: phone sign-in on Android needs it. Later, on Play: opt in to Play App Signing, upload the AAB, add Play's app-signing SHA-256, switch App Check to Play Integrity (empty the debug-token secret). Owner steps: [firebase-deployment.md §3 E](../../docs/firebase-deployment.md#e-courier-android-app-173).
