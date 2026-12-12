// Budget of the tracking page /t (#162, ADR 0023): all the JavaScript it can load
// (entry, static imports, the largest language catalog and the App Check chunk) must
// stay under 50 KB gzip. Runs after `vite build` (needs dist/.vite/manifest.json).
import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const BUDGET = 50 * 1024;
const dist = path.join(import.meta.dirname, "../dist");
const manifest = JSON.parse(readFileSync(path.join(dist, ".vite/manifest.json"), "utf8"));
const gz = (file) => gzipSync(readFileSync(path.join(dist, file)), { level: 9 }).length;

/** Files of a chunk and of everything it imports statically. */
function closure(key, seen = new Set()) {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const dep of manifest[key].imports ?? []) closure(dep, seen);
  return seen;
}

const entry = "t/index.html";
if (!manifest[entry]) {
  console.error(`check-tracking-budget: ${entry} is not in the manifest`);
  process.exit(1);
}
const files = new Set([...closure(entry)].map((key) => manifest[key].file));
const dynamic = manifest[entry].dynamicImports ?? [];
const catalogs = dynamic.filter((key) => key.includes(".json"));
const others = dynamic.filter((key) => !key.includes(".json"));
for (const key of others) for (const dep of closure(key)) files.add(manifest[dep].file);
const biggestCatalog = Math.max(0, ...catalogs.map((key) => gz(manifest[key].file)));

let total = biggestCatalog;
for (const file of files) if (file.endsWith(".js")) total += gz(file);

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
if (total > BUDGET) {
  console.error(`check-tracking-budget: /t loads ${kb(total)} of gzipped JS, over the ${kb(BUDGET)} budget (ADR 0023)`);
  for (const file of files) if (file.endsWith(".js")) console.error(`  ${file} ${kb(gz(file))}`);
  process.exit(1);
}
console.log(`check-tracking-budget: /t loads at most ${kb(total)} of gzipped JS (budget ${kb(BUDGET)})`);
