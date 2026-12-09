// Assemble the single Firebase Hosting site (ADR 0013) from the built packages:
//   artifacts/dropi/dist/public  -> /            (static landing page)
//   artifacts/web/dist           -> /app/, /web-assets/  (Vite React entries)
// into dist/hosting, which firebase.json serves. Runs at the end of
// `pnpm run build` (CI and deploys). Fails if two sources would write the same
// path, so one package can never silently overwrite another's file.
import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.join(root, "dist/hosting");
const sources = ["artifacts/dropi/dist/public", "artifacts/web/dist"];

function files(dir, prefix = "") {
  return readdirSync(dir).flatMap((name) => {
    const rel = path.join(prefix, name);
    return statSync(path.join(dir, name)).isDirectory() ? files(path.join(dir, name), rel) : [rel];
  });
}

const seen = new Map();
for (const src of sources) {
  const dir = path.join(root, src);
  if (!existsSync(dir)) {
    console.error(`assemble-hosting: ${src} is missing; build it first (pnpm run build)`);
    process.exit(1);
  }
  for (const file of files(dir)) {
    if (seen.has(file)) {
      console.error(`assemble-hosting: ${file} exists in both ${seen.get(file)} and ${src}`);
      process.exit(1);
    }
    seen.set(file, src);
  }
}

rmSync(out, { recursive: true, force: true });
for (const src of sources) cpSync(path.join(root, src), out, { recursive: true });
console.log(`assemble-hosting: ${seen.size} files from ${sources.join(" + ")} -> dist/hosting`);
