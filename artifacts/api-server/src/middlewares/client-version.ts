import type { RequestHandler } from "express";
import { ApiHttpError } from "../lib/api-error";
import { flags as defaultReader, type Flags } from "../lib/flags";
import { SEMVER_PATTERN } from "../lib/flags/registry";

// Minimum client version gate (#181, ADR 0014 §9, ADR 0006: 426 app_version_unsupported).
//
// Native apps send `X-Dropi-Client: <app>/<major.minor.patch>[+<build>]`, for example
// `courier/1.4.2+57`. When the runtime setting `client_min_version` has a minimum
// for that app and the version is below it, /api/v1 answers 426. Exempt:
//   - requests without the header, or with one that does not parse (web clients);
//   - GET /v1/config, so an old app can still read minVersion/latestVersion and show
//     its update screen;
//   - requests with an `Idempotency-Key`: replays of actions queued offline (ADR 0014
//     §6), so a courier never loses work done before the minimum was raised (E3).
// This is a compatibility gate, not a security control: the header is self-declared.

export const CLIENT_HEADER = "x-dropi-client";
const HEADER_PATTERN = /^([a-z][a-z0-9-]{0,30})\/(\d{1,6}\.\d{1,6}\.\d{1,6})(?:\+[0-9A-Za-z.-]{1,32})?$/;

export function parseClientHeader(value: string | undefined): { app: string; version: string } | null {
  const match = value?.trim().match(HEADER_PATTERN);
  if (!match || !SEMVER_PATTERN.test(match[2])) return null;
  return { app: match[1], version: match[2] };
}

/** Negative, zero or positive like a comparator; both inputs are validated semver cores. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

export function clientVersionGate(reader: { get(): Promise<Flags> } = defaultReader): RequestHandler {
  return async (req, _res, next) => {
    try {
      const client = parseClientHeader(req.get(CLIENT_HEADER));
      if (!client || req.path === "/config" || req.get("idempotency-key")) return next();
      const minimum = (await reader.get()).client_min_version[client.app];
      if (minimum && compareVersions(client.version, minimum) < 0) {
        return next(
          new ApiHttpError(426, "app_version_unsupported", "This version of the app is no longer supported. Please update it.", {
            app: client.app,
            minVersion: minimum,
          }),
        );
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
