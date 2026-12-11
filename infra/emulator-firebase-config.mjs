#!/usr/bin/env node
// Writes firebase.emulator.json (git-ignored): firebase.json with the Auth emulator's
// local origin added to `connect-src` of the CSPs that allow Firebase sign-in, so the
// enforcing policy (#359) can run unchanged in the emulator tests:
//
//   node infra/emulator-firebase-config.mjs
//   firebase --config firebase.emulator.json emulators:exec ...
//
// Production never uses this file; infra/validate-firebase-config.mjs checks firebase.json.
import { readFileSync, writeFileSync } from "node:fs";

const host = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099";
const origins = [`http://${host}`, `http://localhost:${host.split(":")[1] ?? "9099"}`];
const config = JSON.parse(readFileSync("firebase.json", "utf8"));
let changed = 0;
for (const rule of config.hosting?.headers ?? []) {
  for (const header of rule.headers) {
    if (!/^Content-Security-Policy$/i.test(header.key) || !header.value.includes("identitytoolkit.googleapis.com")) continue;
    header.value = header.value.replace(/connect-src ([^;]*)/, (_, list) => `connect-src ${list} ${origins.join(" ")}`);
    changed++;
  }
}
if (changed === 0) {
  console.error("emulator-firebase-config: no sign-in CSP found in firebase.json");
  process.exit(1);
}
writeFileSync("firebase.emulator.json", `${JSON.stringify(config, null, 2)}\n`);
console.log(`firebase.emulator.json written (${changed} CSP header(s) allow ${origins.join(", ")})`);
