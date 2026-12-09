import { defaultFlags, FLAG_REGISTRY, isFlagKey, type FlagKey, type Flags } from "./registry";

export type ConfigRow = { key: string; value: unknown };
export type ParseWarning = { key: string; reason: "unknown_key" | "invalid_value" };

/**
 * Pure: database rows -> typed flags (ADR 0012 §2). Unknown keys are ignored;
 * a value that fails its schema keeps the default. Warnings name the key only.
 */
export function parseRuntimeConfig(rows: readonly ConfigRow[]): { flags: Flags; warnings: ParseWarning[] } {
  const flags = defaultFlags();
  const warnings: ParseWarning[] = [];
  for (const { key, value } of rows) {
    if (!isFlagKey(key)) {
      warnings.push({ key, reason: "unknown_key" });
      continue;
    }
    const parsed = FLAG_REGISTRY[key].schema.safeParse(value);
    if (parsed.success) (flags as Record<FlagKey, unknown>)[key] = parsed.data;
    else warnings.push({ key, reason: "invalid_value" });
  }
  return { flags, warnings };
}

/** The client-visible subset, under API names (GET /api/v1/config). */
export function clientConfig(flags: Flags): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(FLAG_REGISTRY)) {
    if (def.clientVisible) out[def.apiName] = flags[key as FlagKey];
  }
  return out;
}
