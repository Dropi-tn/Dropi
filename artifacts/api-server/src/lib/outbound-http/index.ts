import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import type { LookupFunction } from "node:net";

/**
 * SSRF-safe outbound HTTP for URLs supplied by users or shops (webhooks, #113).
 *
 * - https only, port 443, no credentials in the URL, no internal host names;
 * - every DNS answer must be a public address (private, loopback, link-local,
 *   cloud metadata, CGNAT, documentation, multicast and reserved ranges are
 *   blocked, including IPv4 embedded in IPv6);
 * - the connection is pinned to the validated address (no second DNS lookup), so
 *   DNS rebinding cannot redirect it; TLS still verifies the original host name;
 * - redirects are not followed; timeout and response-size cap.
 */

export class UnsafeDestinationError extends Error {
  readonly name = "UnsafeDestinationError";
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["2001:db8::", 32],
  ["100::", 64],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

const BLOCKED_HOSTNAMES = [/^localhost$/i, /^metadata(\.google\.internal)?$/i, /\.internal$/i, /\.local$/i, /\.localhost$/i];

/** IPv4 embedded in IPv6 (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d) → the IPv4 part. */
function embeddedIPv4(ip: string): string | null {
  const m = ip.toLowerCase().match(/^(?:::ffff:|::|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (m) return m[1];
  const hex = ip.toLowerCase().match(/^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16);
    return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
  }
  return null;
}

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  if (family === 6) {
    const v4 = embeddedIPv4(ip);
    if (v4) return isPublicAddress(v4);
    return !blocked.check(ip, "ipv6");
  }
  return !blocked.check(ip, "ipv4");
}

/** Static checks on a user-supplied URL (before any DNS resolution). */
export function validateOutboundUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeDestinationError("Invalid URL");
  }
  if (url.protocol !== "https:") throw new UnsafeDestinationError("Only https URLs are allowed");
  if (url.username || url.password) throw new UnsafeDestinationError("Credentials in URLs are not allowed");
  if (url.port && url.port !== "443") throw new UnsafeDestinationError("Only port 443 is allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.some((re) => re.test(host))) throw new UnsafeDestinationError("Internal host names are not allowed");
  if (isIP(host) && !isPublicAddress(host)) throw new UnsafeDestinationError("Non-public IP address");
  return url;
}

export type Resolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
const defaultResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/** Resolve and return one validated public address; every answer must be public. */
export async function resolvePublicAddress(
  url: URL,
  resolve: Resolver = defaultResolver,
): Promise<{ address: string; family: 4 | 6 }> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return { address: host, family: isIP(host) as 4 | 6 };
  let answers: Array<{ address: string; family: number }>;
  try {
    answers = await resolve(host);
  } catch {
    throw new UnsafeDestinationError("Host name does not resolve");
  }
  if (answers.length === 0) throw new UnsafeDestinationError("Host name does not resolve");
  // Reject if ANY answer is non-public: a mixed answer set is a rebinding signal.
  for (const a of answers) {
    if (!isPublicAddress(a.address)) throw new UnsafeDestinationError("Host name resolves to a non-public address");
  }
  return { address: answers[0].address, family: answers[0].family === 6 ? 6 : 4 };
}

export type DeliveryResult = { status: number; body: string };
export type DeliveryOptions = {
  method?: "POST" | "PUT";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  resolve?: Resolver;
  /** Test seam: replaces https.request. */
  request?: typeof https.request;
};

/** Send a request to a user-supplied URL with the protections described above. */
export async function safeDeliver(rawUrl: string, options: DeliveryOptions = {}): Promise<DeliveryResult> {
  const url = validateOutboundUrl(rawUrl);
  const pinned = await resolvePublicAddress(url, options.resolve);
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxBytes = options.maxResponseBytes ?? 64 * 1024;
  const doRequest = options.request ?? https.request;

  // Pin the connection to the validated address; TLS still checks url.hostname.
  const pinnedLookup: LookupFunction = (_hostname, opts, callback) => {
    if (opts && (opts as { all?: boolean }).all) {
      (callback as unknown as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [
        { address: pinned.address, family: pinned.family },
      ]);
    } else {
      callback(null, pinned.address, pinned.family);
    }
  };

  return new Promise<DeliveryResult>((resolveResult, reject) => {
    const req = doRequest(
      {
        protocol: "https:",
        hostname: url.hostname.replace(/^\[|\]$/g, ""),
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: options.method ?? "POST",
        headers: { "user-agent": "Dropi-Webhooks/1", ...(options.headers ?? {}) },
        lookup: pinnedLookup,
        timeout: timeoutMs,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          reject(new UnsafeDestinationError("Redirects are not followed"));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            reject(new UnsafeDestinationError("Response too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolveResult({ status, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new UnsafeDestinationError("Timed out")));
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}
