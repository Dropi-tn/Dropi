# ADR 0014: Courier app as a native Android app built with Expo (React Native)

Status: Accepted; **amended by [ADR 0024](0024-zero-cost-pilot.md)** (2026-12-12): pilot distribution through Firebase App Distribution with an App Check debug token, Play later
Date: 2026-12-07 (revised 2026-12-08: the issue owner chose Expo over the installable PWA); accepted 2026-12-08 by the issue owner, firas-ben-said
Issue: #86 (epics #18–#23, #30; decision #52 item 10)

## Context
Phase 3 replaces ops-by-phone with a courier app (#173 shell, #174 offline queue, #177 API, #178 proof capture). Couriers use **low-end Android phones on unreliable mobile data**. The platform choice affects:
- **Offline:** jobs must stay visible, and pickup/deliver actions must queue and replay with `Idempotency-Key` (#145, #174).
- **Camera:** proof photo compressed to ≤ 200 kB (#20, #178).
- **GPS:** position at pickup and delivery. The live courier map (#30, phase 6) needs **background** location, which a web app cannot provide.
- **Update control:** a minimum supported version (#23, escalation E3) without blocking a courier mid-job.
- **Code sharing:** the repository is a pnpm TypeScript monorepo (ADR 0005), with a generated API client (ADR 0004).
- The workspace already pins React to `19.1.0` "because expo requires it".

## Decision
1. The courier app is an **Expo (React Native) app** in a new workspace package **`artifacts/courier`**, Android only. It reuses `@workspace/api-client-react` (React Query hooks and `setAuthTokenGetter`), `@workspace/api-zod` (form validation) and the `lib/i18n` catalogs (Lingui supports React Native). Web UI components (`lib/ui`) are not reused.
2. **Expo SDK and React:** one Expo SDK version at a time. The workspace React catalog stays pinned to the exact React version that SDK requires, and web apps use the same version. SDK upgrades are their own PRs.
3. **Builds and signing:** development builds (not Expo Go, because native Firebase modules need them). Release builds are produced from GitHub Actions, through EAS Build or a local Gradle build in CI (chosen in #173 on cost). The upload key lives in GitHub Environment secrets, and app signing is managed by Google Play. No signing material in the repository.
4. **Distribution:** Google Play, **internal testing or closed testing track** for the courier team (not a public listing). The Play Console account and its one-time fee are an owner task.
5. **Auth:** Firebase phone sign-in through the native Firebase SDK (`@react-native-firebase/auth`, with Play Integrity as the App Check provider). The ID token goes to the API as a bearer token, like the web apps (ADR 0007).
6. **Offline:** the job list is cached and actions are queued in **SQLite** (`expo-sqlite`), then replayed in order with their `Idempotency-Key` when the network returns (#174). Unsent actions are visible to the courier.
7. **Camera:** `expo-image-picker` (camera source), then `expo-image-manipulator` resize and compression to ≤ 200 kB before upload (#178).
8. **Location:** foreground location at pickup, delivery and failed attempt from the start. **Background location** (#30) only once that phase starts, using `expo-location` with a task and a foreground-service notification. It needs the Play Console background-location declaration and a privacy notice update. Location data and its retention go into the retention register (#85).
9. **Updates and minimum version (#23):** the app sends its native version and build number in a request header. Below the minimum, the API answers 426 **except** for replays of queued actions, so a courier never loses work. JavaScript-only fixes may ship as **over-the-air updates** (EAS Update or Expo's self-hosted updates protocol) on a channel tied to the native version. Native changes go through a Play release.
10. **Tests:** unit tests with Jest (React Native preset). End-to-end tests on an Android emulator are a follow-up. The API is tested as today.

### Criteria comparison (why Expo over the PWA)
| Criterion | Expo (chosen) | Installable PWA |
|---|---|---|
| **Background GPS** (#30) | **Yes** | No |
| Offline shell and action queue | Yes (SQLite) | Yes (service worker, IndexedDB; the browser may evict storage) |
| Camera and compression | Yes | Yes |
| Update control (#23) | Store release for native changes; OTA for JS | Immediate on next load |
| Distribution | Play internal or closed testing | URL plus install prompt |
| Code sharing with web apps | API client, zod schemas, i18n catalogs | Everything, including UI |
| Tooling cost | New pipeline (Android builds, signing, store), device testing | Existing Vite pipeline |

## Alternatives considered
- **Installable PWA** in `artifacts/web` (the first proposal of this ADR). It is cheaper to build and reuses the web UI, but it cannot track location in the background, and Android may clear its offline storage. Rejected by the issue owner in favour of the native capabilities.
- **Capacitor** (web code in a native shell). It reuses the web UI and has native plugins, but it is a third UI runtime model, and the team already has the React and Expo pin. Not chosen.
- **Bare React Native without Expo.** More native configuration to maintain, and no managed build or update service. Not chosen.

## Consequences
- A second UI stack (React Native) next to the web apps, and courier screens are built separately from web screens.
- New operational work: the Play Console account, signing and upload keys, release tracks, OTA channels, and device testing on low-end Android.
- The React pin stays and moves only with Expo SDK upgrades (ADR 0013).
- Issues #173 (shell), #174 (offline queue) and #178 (proof capture) are scoped for a PWA today and must be re-scoped for Expo: SQLite instead of IndexedDB, native camera, Play distribution.
- Background location carries Play policy review and privacy obligations when #30 starts.

## Affected components
New `artifacts/courier` (Expo), `pnpm-workspace.yaml` (catalog and React pin), root `tsconfig.json` (if it is a TypeScript project reference), `.github/workflows/` (Android build and release job), `lib/api-spec/openapi.yaml` (version header and 426, #23), `lib/i18n` (shared catalogs), [frontend](../architecture/frontend.md), retention register (#85).

## References
#18, #19, #20, #21, #23, #30, #52, #85, #145, #173, #174, #177, #178; ADR 0004, 0005, 0007, 0013 (proposed).
