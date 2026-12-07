# ADR 0014: Courier app as an installable PWA (Expo only if background GPS becomes a requirement)

Status: Proposed
Date: 2026-12-07
Issue: #86 (epics #18–#23, #30; decision #52 item 10)

## Context
Phase 3 replaces ops-by-phone with a courier app (#173 shell, #174 offline queue, #177 API, #178 proof capture). Couriers use **low-end Android phones on unreliable mobile data**. The platform choice affects:
- **Offline:** jobs must stay visible, and pickup/deliver actions must queue and replay with `Idempotency-Key` (#145, #174).
- **Camera:** proof photo compressed to ≤ 200 kB (#20, #178).
- **GPS:** position at pickup and delivery. The live courier map (#30, phase 6) would like **background** location; the plan notes that this would need a native app.
- **Update control:** a minimum supported version (#23, escalation E3) without blocking a courier mid-job.
- **Cost and team:** a small web team; the repository is a pnpm TypeScript monorepo (ADR 0005). The frontend ADR (0013, proposed) reserves `/courier/*` in `artifacts/web` for a PWA.
- The React version is pinned to `19.1.0` "because expo requires it", but no Expo app exists.

## Decision
1. Build the courier app as an **installable PWA**: entry `courier/index.html` in `artifacts/web`, served at `/courier/*` on the main Hosting site (ADR 0013). It reuses the generated API client, `lib/ui`, `lib/i18n` and Firebase Auth like the other apps.
2. **Offline:** a service worker precaches the shell and caches today's jobs (#173). Actions go to an IndexedDB queue and are replayed in order with their `Idempotency-Key` when the app is online or regains focus (#174). The Background Sync API is used where available, as an optimisation only. `navigator.storage.persist()` is requested to reduce eviction of the queue.
3. **Camera:** `<input type="file" accept="image/*" capture="environment">`, then client-side resize and compression to ≤ 200 kB before upload (#178). No custom camera UI.
4. **Location:** foreground Geolocation API at pickup, delivery and failed attempt only. **No background tracking** in the PWA. #30 starts with positions sent while the app is open.
5. **Updates and minimum version (#23):** the build id is sent in a request header. Below the minimum, the API answers 426 **except** for the replay of queued actions, so a courier never loses work. The service worker activates a new version after the queue is empty.
6. **Installation:** "Add to Home screen" through the web app manifest and an install prompt (#173). A Play Store listing through a Trusted Web Activity is optional later and does not change the code.
7. **Revisit trigger:** if a phase requires background GPS (#30) or another native-only capability, write a new ADR for an Expo app in `artifacts/courier`, reusing the API client and i18n catalogs. This ADR is then superseded for the parts that change.
8. **React pin:** because no Expo app is planned, the `react`/`react-dom` catalog entries move from the exact `19.1.0` pin to `^19` once this ADR and ADR 0013 are accepted (a separate small PR, with Dependabot handling updates).

### Criteria comparison
| Criterion | Installable PWA | Expo (React Native) |
|---|---|---|
| Offline shell and action queue | Yes (service worker, IndexedDB) | Yes (SQLite or AsyncStorage) |
| Camera and compression | Yes (file capture plus canvas resize) | Yes (expo-camera, image-manipulator) |
| Foreground GPS | Yes | Yes |
| **Background GPS** (#30) | **No** | Yes (with OS permission prompts and battery cost) |
| Update control (#23) | Immediate on next load; we control rollout | Store review for native changes; OTA updates for JS (EAS Update) |
| Distribution | URL plus install prompt; no store needed | Play Store (one-time developer fee); internal testing tracks |
| Code sharing with web apps | Full (same package, hooks, UI, i18n) | API client and catalogs only; UI rebuilt in React Native |
| Team and tooling cost | Existing Vite pipeline, Playwright tests | New build pipeline (EAS or local Android builds), signing keys, device testing |
| Low-end device footprint | No install size beyond cache | APK of several tens of MB |

## Alternatives considered
- **Expo now.** It brings background GPS, which no accepted requirement needs yet (#30 is phase 6). In exchange it adds a second UI stack, store releases, signing-key management and a slower update path for a pilot-sized courier team. Rejected for now; it remains the path in point 7.
- **Plain responsive web pages without install or offline.** They fail the offline requirement (#174), and couriers lose actions in dead zones. Rejected.
- **Capacitor (PWA wrapped natively).** It gives native plugins such as background location while reusing the web code. It is a reasonable middle path if point 7 triggers, and should be evaluated against Expo then. Not needed now.

## Consequences
- The courier app ships with the existing web toolchain and deploy. Updates reach couriers on their next load.
- Background location is unavailable. Live tracking (#30) is limited to couriers with the app open, and the ADR records that limit.
- Browser storage can be cleared by the user or the OS. The queue must therefore show unsent actions clearly and replay quickly (#174).
- iOS is not a target (couriers use Android). The PWA works on iOS Safari with fewer capabilities, such as no Background Sync.
- The exact React pin is removed (point 8).

## Affected components
`artifacts/web` (`courier` entry, service worker, manifest), `lib/api-spec/openapi.yaml` (version header and 426, #23), `pnpm-workspace.yaml` (React catalog), `firebase.json` (`/courier/**` rewrite, service-worker caching headers), [frontend](../architecture/frontend.md).

## References
#18, #19, #20, #21, #23, #30, #52, #145, #173, #174, #177, #178; ADR 0005, 0013 (proposed).
