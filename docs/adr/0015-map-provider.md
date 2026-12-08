# ADR 0015: Map provider: Leaflet with OSM-based raster tiles from a keyed provider, loaded only on demand

Status: Accepted
Date: 2026-12-07; accepted 2026-12-08 by the issue owner, firas-ben-said
Issue: #137 (epic #9; address book #136/#138; live map #30; decision #52 item 10)

## Context
Addresses are entered as **structured text** (governorate → delegation → area, plus a mandatory landmark, #100/#138). A map pin is **optional** and only adds precision for couriers. Later phases may show a courier position (#30, phase 6). Constraints:
- Users are on low-end Android phones and pay for **mobile data**. The landing page and apps have tight JavaScript budgets (ADR 0013, proposed).
- Three languages, with Arabic labels and RTL (#17).
- The pilot budget is small, and a map that bills per load is a cost risk.
- Privacy: whoever serves the map sees the user's IP address and the area being viewed.
- No map code or dependency exists yet. Keys must stay server-side or be restricted (security rules).

Pricing and terms below are from memory and **were not re-verified** while writing this ADR (the environment could not reach the providers' sites). Re-check them on each provider's pricing and terms pages before acceptance.

## Decision
1. **Library: Leaflet** (about 40 KB gzip with its CSS), loaded with a **dynamic import only when the user taps "Add a pin"** in the address form (#138). No map code is in the initial bundle, and screens without a pin never download tiles.
2. **Tiles: OpenStreetMap-based raster tiles from a commercial tile provider with an API key restricted to our domains** (for example MapTiler or Stadia Maps; the provider is chosen on price at acceptance). The public `tile.openstreetmap.org` servers are **not** used in production: their usage policy does not allow an app's production traffic. OSM attribution is shown as the licence (ODbL) requires.
3. **Labels:** tiles that show local names (Arabic and French as mapped in OSM for Tunisia). The UI around the map (buttons, hints) is translated through `lib/i18n`. No geocoding search and no reverse geocoding: the structured fields stay the source of truth, and the pin only stores `lat`/`lng` (#100).
4. **Data budget:** one pin session is centred on the selected delegation with a limited zoom range (city level to street level). The target is **≤ 500 KB of tiles per pin session**, measured in #138 on a throttled 3G profile. A "skip the pin" path is always available, and the map has a keyboard and non-map alternative (#138).
5. **Couriers and ops** open directions through a **deep link** (`geo:` URI, or a maps URL with coordinates) that hands off to the phone's navigation app. That costs us no API usage.
6. **Security and privacy:** the tile key is a public, referrer-restricted key (it is visible in the browser by design, so it is not a secret). The tile host is added to the app's CSP `img-src`. The privacy notice names the tile provider as a recipient of IP addresses when a user opens the map.
7. **Live map (#30)** reuses Leaflet with the same provider. A higher tile volume there means re-checking the plan when #30 starts.

## Alternatives considered
- **Google Maps JavaScript API.** Good coverage and Arabic labels, and couriers already know it. But it bills per map load beyond a free monthly allowance, its script is large (hundreds of KB), it needs a billing account tied to the GCP project, it sends more user data to Google, and its terms restrict mixing with non-Google data. Rejected for the pin. Google Maps stays the courier's navigation app through a deep link (point 5).
- **MapLibre GL with vector tiles.** Sharper maps, client-side language switching and potentially less data at high zoom. But the library is several times larger than Leaflet (about 200 KB or more gzip) and needs WebGL, which is a poor fit for low-end phones. Reconsider for #30 if needed.
- **Public OSM tile servers (`tile.openstreetmap.org`).** Free, but the usage policy forbids this kind of production use, and there is no service guarantee. Allowed for local development only.
- **Self-hosted tiles (Protomaps PMTiles on Cloud Storage).** No per-request vendor, and costs are only storage and egress. But it needs a tile build pipeline and maintenance. A good later option if provider costs grow.
- **No map at all.** Structured address plus landmark is the primary method in any case. The pin is cheap to make optional, and it helps couriers in areas without street names, so a lazy optional map is kept.

## Consequences
- No map cost or download for users who skip the pin. Users who use it download about one Leaflet bundle plus a capped set of tiles.
- A new third-party host (the tile provider) appears in the CSP and the privacy notice. A provider account and a restricted key are needed for dev and prod.
- Leaflet becomes the map library for every app (customer, ops, courier). Adding another needs an ADR.
- Provider pricing must be confirmed at acceptance, and again before #30.

## Affected components
`artifacts/web` (lazy map component in the address form, #138; later #30), `firebase.json` headers (CSP `img-src`, when CSP is introduced), `lib/db` `addresses.lat/lng` (#100, already planned), privacy notice and retention register (#85), [integrations](../architecture/integrations.md).

## References
#9, #17, #30, #52, #85, #100, #136, #138; ADR 0013 (proposed). OSM tile usage policy and ODbL attribution requirements (operations.osmfoundation.org, openstreetmap.org/copyright), to be cited with access dates at acceptance.
