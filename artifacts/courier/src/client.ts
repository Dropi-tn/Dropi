// What the app tells the API about itself (#181, ADR 0014 §9): X-Dropi-Client.

const SEMVER = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const BUILD = /^[0-9A-Za-z.-]{1,32}$/;

/** `courier/1.4.2+57`, or null when the native version can't be read (dev tools). */
export function clientHeader(version: string | null | undefined, build: string | null | undefined): string | null {
  if (!version || !SEMVER.test(version)) return null;
  return build && BUILD.test(build) ? `courier/${version}+${build}` : `courier/${version}`;
}

/** The web page where someone applies to become a courier (#588, #612): same origin as the API. */
export const applyUrl = (base: string): string => `${base}/app/courier`;

/** The API base URL: the deployed site (same-origin /api there) or the emulators. */
export function apiBaseUrl(value: string | undefined, { allowHttp = false } = {}): string {
  const url = (value ?? "").trim().replace(/\/+$/, "");
  if (!(allowHttp ? /^https?:\/\/[^\s/]+/ : /^https:\/\/[^\s/]+/).test(url)) {
    throw new Error("EXPO_PUBLIC_API_BASE_URL must be an https URL, e.g. https://dropi-tn.web.app (http only in dev builds)");
  }
  return url;
}
