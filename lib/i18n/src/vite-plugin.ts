import { readFileSync } from "node:fs";
import { compileMessageOrThrow } from "@lingui/message-utils/compileMessage";
import type { Plugin } from "vite";

/**
 * Compiles a catalog at build time (ADR 0013): `import messages from
 * "@workspace/i18n/catalogs/fr.json?lingui"` yields Lingui's compiled messages,
 * so no ICU parser ships to the phone. Each language is its own chunk when
 * imported dynamically. A malformed ICU message fails the build.
 * `?lingui=t` keeps only one namespace (`t.*`), for pages that must stay small (#162).
 */
export function linguiCatalogs(): Plugin {
  // A virtual id that does not end in ".json", so Vite's JSON plugin leaves it alone.
  const PREFIX = "\0dropi-lingui:";
  const SUFFIX = ".catalog.js";
  return {
    name: "dropi-lingui-catalogs",
    enforce: "pre",
    async resolveId(source, importer) {
      const [path, query] = source.split("?");
      const ns = /^lingui(?:=([a-z]+))?$/.exec(query ?? "");
      if (!ns || !path.endsWith(".json")) return null;
      const resolved = await this.resolve(path, importer, { skipSelf: true });
      if (!resolved) return null;
      return PREFIX + resolved.id + (ns[1] ? `#${ns[1]}` : "") + SUFFIX;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const [file, ns] = id.slice(PREFIX.length, -SUFFIX.length).split("#");
      this.addWatchFile(file);
      const source = pickNamespace(JSON.parse(readFileSync(file, "utf8")) as Record<string, string>, ns);
      return `export default ${JSON.stringify(compileCatalog(source, file))};`;
    },
  };
}

/** Only the messages of one namespace (`t` → `t.*`), or all of them without one. */
export function pickNamespace(source: Record<string, string>, ns?: string): Record<string, string> {
  if (!ns) return source;
  return Object.fromEntries(Object.entries(source).filter(([id]) => id.startsWith(`${ns}.`)));
}

export function compileCatalog(source: Record<string, string>, file = "catalog"): Record<string, unknown> {
  const compiled: Record<string, unknown> = {};
  for (const [id, message] of Object.entries(source)) {
    try {
      compiled[id] = compileMessageOrThrow(message);
    } catch (err) {
      throw new Error(`${file}: invalid ICU message "${id}": ${(err as Error).message}`, { cause: err });
    }
  }
  return compiled;
}
