import { createHash } from "node:crypto";

/**
 * SHA-256 of the trimmed, lower-cased address: how `email_suppressions` names an address
 * (#228), so the table never holds the address itself (as `rate_limits` does).
 */
export function addressSha256(address: string): string {
  return createHash("sha256").update(address.trim().toLowerCase()).digest("hex");
}
