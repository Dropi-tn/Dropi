import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { db, pool, runtimeConfigTable } from "@workspace/db";
import { recordAuditEvent } from "../lib/audit";
import { FLAG_KEYS, FLAG_REGISTRY, isFlagKey, type FlagKey } from "../lib/flags";

// Set or reset a feature flag / runtime setting (ADR 0012 §5, #75). Runs only from
// the manual "Set a feature flag" workflow (production Environment, PROD_DEPLOYERS)
// or against a throwaway database:
//
//   CONFIG_KEY=booking CONFIG_VALUE=true CONFIG_OPERATOR=<github login> \
//     pnpm --filter @workspace/api-server exec tsx src/cli/set-config.ts
//
// CONFIG_VALUE is JSON (true, false, ["tunis"]) or `default` to delete the row
// (back to the registry default). The change and its audit event (config.set,
// { key, from, to }) are written in one transaction; re-running is a no-op.
// Instances pick the change up within the 60 s cache TTL.

export class ConfigChangeError extends Error {}

export type ConfigChange = { key: string; value: string; operator: string };
export type ConfigChangeResult = { key: FlagKey; from: unknown; to: unknown; changed: boolean };

export async function changeConfig(input: ConfigChange): Promise<ConfigChangeResult> {
  const key = input.key.trim();
  if (!isFlagKey(key)) throw new ConfigChangeError(`CONFIG_KEY must be one of: ${FLAG_KEYS.join(", ")}.`);
  if (!/^[A-Za-z0-9-]{1,39}$/.test(input.operator)) throw new ConfigChangeError("CONFIG_OPERATOR must be a GitHub login.");

  let to: unknown = null; // null = row deleted, registry default applies
  if (input.value.trim() !== "default") {
    let raw: unknown;
    try {
      raw = JSON.parse(input.value);
    } catch {
      throw new ConfigChangeError('CONFIG_VALUE must be JSON (true, false, ["tunis"]) or `default`.');
    }
    const parsed = FLAG_REGISTRY[key].schema.safeParse(raw);
    if (!parsed.success) throw new ConfigChangeError(`CONFIG_VALUE is not valid for ${key}.`);
    to = parsed.data;
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: runtimeConfigTable.value })
      .from(runtimeConfigTable)
      .where(eq(runtimeConfigTable.key, key))
      .for("update");
    const from = row ? row.value : null;
    if (JSON.stringify(from) === JSON.stringify(to)) return { key, from, to, changed: false };

    if (to === null) {
      await tx.delete(runtimeConfigTable).where(eq(runtimeConfigTable.key, key));
    } else {
      const updatedBy = `github:${input.operator}`;
      await tx
        .insert(runtimeConfigTable)
        .values({ key, value: to, updatedBy })
        .onConflictDoUpdate({ target: runtimeConfigTable.key, set: { value: to, updatedBy, updatedAt: new Date() } });
    }
    await recordAuditEvent(tx, {
      actorId: null,
      actorRole: "system",
      action: "config.set",
      entityType: "runtime_config",
      entityId: key,
      summary: { key, from, to, via: "github-workflow", githubLogin: input.operator },
    });
    return { key, from, to, changed: true };
  });
}

async function main(): Promise<number> {
  try {
    const r = await changeConfig({
      key: process.env.CONFIG_KEY ?? "",
      value: process.env.CONFIG_VALUE ?? "",
      operator: process.env.CONFIG_OPERATOR ?? "",
    });
    const show = (v: unknown) => (v === null ? "default" : JSON.stringify(v));
    console.log(
      r.changed
        ? `${r.key}: ${show(r.from)} -> ${show(r.to)} (audited). Live on every instance within 60 s.`
        : `No change: ${r.key} is already ${show(r.to)}.`,
    );
    return 0;
  } catch (err) {
    if (err instanceof ConfigChangeError) {
      console.error(`::error::${err.message}`);
      return 1;
    }
    throw err;
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
