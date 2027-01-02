#!/usr/bin/env node
// Validates the Firebase deployment configuration against the built artifacts.
// Run after building the web app and the functions bundle (with its
// node_modules installed). Exits non-zero with actionable messages.
//
//   node infra/validate-firebase-config.mjs
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const ok = (msg) => console.log(`  ✔ ${msg}`);
const fail = (msg) => errors.push(msg);

function readJson(rel) {
  const file = path.join(root, rel);
  if (!existsSync(file)) {
    fail(`${rel} is missing`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    fail(`${rel} is not valid JSON: ${err.message}`);
    return null;
  }
}

const rewriteIndex = (h, source) => (h.rewrites ?? []).findIndex((r) => r.source === source);
const config = readJson("firebase.json");
if (!config) {
  console.error(errors.join("\n"));
  process.exit(1);
}
ok("firebase.json parses");

// --- Hosting -------------------------------------------------------------
const hosting = config.hosting;
if (!hosting || Array.isArray(hosting)) {
  fail("firebase.json: expected a single `hosting` object");
} else {
  const publicDir = path.join(root, hosting.public ?? "");
  if (!existsSync(path.join(publicDir, "index.html"))) {
    fail(`hosting.public (${hosting.public}) has no index.html — build and assemble first (pnpm run build)`);
  } else {
    ok(`hosting.public contains index.html`);
    checkCsp(hosting, readFileSync(path.join(publicDir, "index.html"), "utf8"));
  }
  // The terms of service (/terms, #150) and privacy notice (/privacy, #84) pages must be
  // published, and stay script- and inline-style-free so the landing CSP needs no extra
  // hash for them.
  for (const [page, issue] of [
    ["terms.html", "#150"],
    ["privacy.html", "#84"],
  ]) {
    const file = path.join(publicDir, page);
    if (!existsSync(file)) fail(`hosting.public (${hosting.public}) has no ${page} (artifacts/dropi, ${issue})`);
    else if (/<script\b|<style\b|\sstyle\s*=/i.test(readFileSync(file, "utf8")))
      fail(`${page} must have no <script>, <style> or style= attribute (enforced CSP, ${issue})`);
    else ok(`${page} is published, with no script or inline style (${issue})`);
  }
  // Every rewrite to a file must point at a built file (e.g. /app/index.html from artifacts/web, #131).
  for (const rewrite of hosting.rewrites ?? []) {
    if (!rewrite.destination) continue;
    if (existsSync(path.join(publicDir, rewrite.destination))) ok(`rewrite ${rewrite.source} -> ${rewrite.destination} exists`);
    else fail(`rewrite ${rewrite.source} -> ${rewrite.destination}: no such file in ${hosting.public}`);
  }
  if (rewriteIndex(hosting, "**") !== (hosting.rewrites ?? []).length - 1) fail("the catch-all ** rewrite must be the last one");
  checkOpsHeaders(hosting);
  checkTrackingHeaders(hosting);
  checkUnsubscribeHeaders(hosting);
  checkCorp(hosting);
}

// --- Cross-Origin-Resource-Policy (#375, ZAP 90004) ---------------------------
// No other site may embed our scripts, styles, images or API answers. Navigations
// (the Google sign-in popup) are not affected by CORP.
function checkCorp(hostingConfig) {
  const value = (hostingConfig.headers ?? [])
    .filter((h) => h.source === "**")
    .flatMap((h) => h.headers ?? [])
    .find((h) => h.key.toLowerCase() === "cross-origin-resource-policy")?.value;
  if (value === "same-origin") ok("every response sends Cross-Origin-Resource-Policy: same-origin");
  else fail(`the ** headers must send Cross-Origin-Resource-Policy: same-origin (got ${value ?? "none"}, #375)`);
}

// --- Ops console (/ops, ADR 0013, #141) ------------------------------------
// The console shares the origin (and the Firebase session) with the customer app, so
// ADR 0013 makes these controls mandatory: never cached, never indexed, and a CSP.
function checkOpsHeaders(hostingConfig) {
  if (rewriteIndex(hostingConfig, "/ops{,/**}") === -1) return; // no console deployed
  const headers = new Map(
    (hostingConfig.headers ?? [])
      .filter((h) => h.source === "/ops{,/**}")
      .flatMap((h) => h.headers ?? [])
      .map((h) => [h.key.toLowerCase(), h.value]),
  );
  const problems = [];
  if (headers.get("cache-control") !== "no-store") problems.push("Cache-Control: no-store");
  if (!/\bnoindex\b/.test(headers.get("x-robots-tag") ?? "")) problems.push("X-Robots-Tag: noindex");
  // Enforced, not Report-Only (#359).
  if (!headers.has("content-security-policy")) {
    problems.push("an enforcing Content-Security-Policy");
  }
  if (problems.length > 0) fail(`/ops{,/**} must send ${problems.join(", ")} (ADR 0013)`);
  else ok("/ops is no-store, noindex and has a CSP (ADR 0013)");
}

// --- Tracking page (/t, #162, ADR 0023) -------------------------------------
// The URL holds the recipient's token: never cached, never indexed, never sent as a Referer.
function checkTrackingHeaders(hostingConfig) {
  if (rewriteIndex(hostingConfig, "/t{,/**}") === -1) return; // no tracking page deployed
  const headers = new Map(
    (hostingConfig.headers ?? [])
      .filter((h) => h.source === "/t{,/**}")
      .flatMap((h) => h.headers ?? [])
      .map((h) => [h.key.toLowerCase(), h.value]),
  );
  const problems = [];
  if (headers.get("cache-control") !== "no-store") problems.push("Cache-Control: no-store");
  if (!/\bnoindex\b/.test(headers.get("x-robots-tag") ?? "")) problems.push("X-Robots-Tag: noindex");
  if (headers.get("referrer-policy") !== "no-referrer") problems.push("Referrer-Policy: no-referrer");
  if (!headers.has("content-security-policy")) problems.push("an enforcing Content-Security-Policy");
  if (problems.length > 0) fail(`/t{,/**} must send ${problems.join(", ")} (#162)`);
  else ok("/t is no-store, noindex, no-referrer and has a CSP (#162)");
}

// --- Unsubscribe page (/u, #229) -------------------------------------------
// The URL holds an unsubscribe token: same rules as /t (never cached, never indexed, never
// sent as a Referer), and it must come before the catch-all rewrite to be served at all.
function checkUnsubscribeHeaders(hostingConfig) {
  const index = rewriteIndex(hostingConfig, "/u{,/**}");
  if (index === -1) return; // no unsubscribe page deployed
  const catchAll = rewriteIndex(hostingConfig, "**");
  if (catchAll !== -1 && catchAll < index) fail("/u{,/**} must be rewritten before ** (#229)");
  const headers = new Map(
    (hostingConfig.headers ?? [])
      .filter((h) => h.source === "/u{,/**}")
      .flatMap((h) => h.headers ?? [])
      .map((h) => [h.key.toLowerCase(), h.value]),
  );
  const problems = [];
  if (headers.get("cache-control") !== "no-store") problems.push("Cache-Control: no-store");
  if (!/\bnoindex\b/.test(headers.get("x-robots-tag") ?? "")) problems.push("X-Robots-Tag: noindex");
  if (headers.get("referrer-policy") !== "no-referrer") problems.push("Referrer-Policy: no-referrer");
  if (!headers.has("content-security-policy")) problems.push("an enforcing Content-Security-Policy");
  if (problems.length > 0) fail(`/u{,/**} must send ${problems.join(", ")} (#229)`);
  else ok("/u is no-store, noindex, no-referrer and has a CSP (#229)");
}

// --- Content-Security-Policy (#79) ---------------------------------------
// The landing page has an inline <style> (its script is a module since #124); the
// CSP allows it by sha256 hash. Any edit changes the hash, so the built index.html
// is checked here (CI and every deploy) instead of finding out in production.
function checkCsp(hostingConfig, html) {
  const csp = (hostingConfig.headers ?? [])
    .filter((h) => h.source === "**")
    .flatMap((h) => h.headers ?? [])
    .find((h) => /^Content-Security-Policy$/i.test(h.key)); // enforced, not Report-Only (#359)
  if (!csp) {
    fail('firebase.json: no enforcing Content-Security-Policy header on source "**"');
    return;
  }
  const directives = new Map(
    csp.value
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .filter((d) => d[0])
      .map(([name, ...v]) => [name.toLowerCase(), v]),
  );
  const sha256 = (text) => `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
  const inline = (tag) =>
    [...html.matchAll(new RegExp(String.raw`<${tag}\b([^>]*)>([\s\S]*?)</${tag}>`, "gi"))]
      .filter(([, attrs]) => !/\bsrc\s*=/i.test(attrs))
      .map(([, , body]) => body);
  // The landing script is a Vite module since #124: no inline script may come back.
  const inlineScripts = inline("script");
  if (inlineScripts.length > 0)
    fail(`the built index.html has ${inlineScripts.length} inline <script>; put code in artifacts/dropi/src (#124)`);
  else ok("no inline <script> in the built index.html (#124)");
  for (const [tag, directive] of [
    ["script", "script-src"],
    ["style", "style-src"],
  ]) {
    const allowed = directives.get(directive) ?? directives.get("default-src") ?? [];
    if (allowed.includes("'unsafe-inline'")) fail(`${csp.key}: ${directive} must not allow 'unsafe-inline' (use hashes)`);
    for (const body of inline(tag)) {
      const hash = sha256(body);
      if (!allowed.includes(hash)) {
        fail(
          `${csp.key}: ${directive} does not allow the inline <${tag}> of the built index.html; replace its stale hash with ${hash}`,
        );
      }
    }
  }
  ok(`${csp.key} allows every inline script and style of index.html by hash`);
}

// --- Functions -----------------------------------------------------------
const functionsConfigs = Array.isArray(config.functions) ? config.functions : config.functions ? [config.functions] : [];
if (functionsConfigs.length === 0) fail("firebase.json: no `functions` config");

const exportedEndpoints = new Map(); // functionId -> endpoint
for (const fn of functionsConfigs) {
  const srcDir = path.join(root, fn.source ?? "");
  const manifestPath = path.join(srcDir, "package.json");
  if (!existsSync(manifestPath)) {
    fail(`functions source ${fn.source} has no package.json — run: pnpm --filter @workspace/api-server run build:firebase`);
    continue;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const ignore = fn.ignore ?? [];
  for (const pattern of ["*.local", ".env*"]) {
    if (!ignore.includes(pattern)) {
      fail(
        `functions.ignore must contain "${pattern}" (a custom ignore list replaces the CLI defaults, so local secret files would be uploaded)`,
      );
    }
  }
  const runtimeMajor = String(fn.runtime ?? "").replace(/^nodejs/, "");
  if (String(manifest.engines?.node) !== runtimeMajor) {
    fail(`functions runtime ${fn.runtime} does not match ${fn.source}/package.json engines.node=${manifest.engines?.node}`);
  } else {
    ok(`functions runtime ${fn.runtime} matches bundle engines`);
  }
  if (!existsSync(path.join(srcDir, "node_modules", "firebase-functions"))) {
    fail(`functions source ${fn.source} has no node_modules — run: npm install --omit=dev --prefix ${fn.source}`);
    continue;
  }
  const entry = path.join(srcDir, manifest.main ?? "index.js");
  let mod;
  try {
    mod = await import(pathToFileURL(entry).href);
  } catch (err) {
    fail(`functions bundle ${path.relative(root, entry)} failed to load: ${err.stack ?? err}`);
    continue;
  }
  for (const [name, value] of Object.entries(mod)) {
    if (value && typeof value === "function" && value.__endpoint) {
      exportedEndpoints.set(name, value.__endpoint);
    }
  }
  ok(`functions bundle loads; exports: ${[...exportedEndpoints.keys()].join(", ") || "(none)"}`);
}

for (const [name, ep] of exportedEndpoints) {
  if (ep.platform !== "gcfv2") fail(`function ${name}: expected 2nd gen (gcfv2), got ${ep.platform}`);
  if (!ep.serviceAccountEmail) {
    fail(`function ${name}: no dedicated serviceAccount set (would run as the default compute SA)`);
  }
}

// --- Scheduled functions (#114) -------------------------------------------
// Cloud Scheduler jobs are created by the deploy for every onSchedule export. They
// must run in the same region as the API (data and logs stay in europe-west1), state
// their time zone (the default is UTC, an hour off Tunisia) and declare the Postgres
// secret: every planned job (outbox relay, retention, reconciliation) reads Postgres,
// and a job without it fails only at run time, in production.
const FUNCTION_REGION = "europe-west1";
for (const [name, ep] of exportedEndpoints) {
  if (!ep.scheduleTrigger) continue;
  const problems = [];
  if (ep.region?.length !== 1 || ep.region[0] !== FUNCTION_REGION) {
    problems.push(`must deploy to ${FUNCTION_REGION} only (got ${ep.region?.join(", ") ?? "the default us-central1"})`);
  }
  if (!ep.scheduleTrigger.timeZone) problems.push('must set timeZone (e.g. "Africa/Tunis"); the default is UTC');
  const secrets = (ep.secretEnvironmentVariables ?? []).map((s) => s.key);
  if (!secrets.includes("DATABASE_URL")) problems.push("must declare secrets: [DATABASE_URL]");
  if (problems.length > 0) for (const p of problems) fail(`scheduled function ${name}: ${p}`);
  else
    ok(
      `scheduled function ${name}: ${ep.scheduleTrigger.schedule} (${ep.scheduleTrigger.timeZone}), ${FUNCTION_REGION}, secrets declared`,
    );
}

// --- Rewrites ↔ functions consistency -----------------------------------
for (const rewrite of hosting?.rewrites ?? []) {
  const target = typeof rewrite.function === "string" ? { functionId: rewrite.function } : rewrite.function;
  if (!target) continue;
  const ep = exportedEndpoints.get(target.functionId);
  if (!ep) {
    fail(`hosting rewrite ${rewrite.source} targets function "${target.functionId}", which the bundle does not export`);
    continue;
  }
  const region = target.region ?? "us-central1";
  if (!ep.region?.includes(region)) {
    fail(
      `hosting rewrite ${rewrite.source} uses region ${region} but function ${target.functionId} deploys to ${ep.region?.join(", ")}`,
    );
  } else {
    ok(`rewrite ${rewrite.source} -> ${target.functionId} (${region}) matches the function`);
  }
  if (!ep.httpsTrigger?.invoker?.includes("public")) {
    fail(`function ${target.functionId} is behind a Hosting rewrite but is not public (invoker: "public")`);
  }
}

// --- Firestore (email queue only, ADR 0011 / #224) ------------------------
// The `mail` queue holds personal data and only server identities write it, so the
// rules must exist and must not grant any client access (allow ... if false only).
const firestore = config.firestore;
if (!firestore || Array.isArray(firestore)) {
  fail("firebase.json: expected a single `firestore` object (rules for the email queue, #224)");
} else {
  if (firestore.database !== "(default)") {
    fail(
      `firestore.database must be "(default)" (the existing eur3 database used by the email queue), got ${firestore.database}`,
    );
  }
  const rulesFile = path.join(root, firestore.rules ?? "");
  if (!firestore.rules || !existsSync(rulesFile)) {
    fail(`firestore.rules file ${firestore.rules ?? "(not set)"} is missing`);
  } else {
    const source = readFileSync(rulesFile, "utf8").replace(/\/\/.*$/gm, "");
    const allows = [...source.matchAll(/\ballow\b[^;]*;/g)].map((m) => m[0].replace(/\s+/g, " "));
    if (!/rules_version\s*=\s*'2'/.test(source)) {
      fail(`${firestore.rules} must declare rules_version = '2'`);
    } else if (allows.length === 0) {
      fail(`${firestore.rules} has no allow statement (expected an explicit deny-all: allow read, write: if false;)`);
    } else if (allows.some((a) => !/:\s*if\s+false\s*;$/.test(a))) {
      fail(
        `${firestore.rules} grants client access (${allows.filter((a) => !/:\s*if\s+false\s*;$/.test(a)).join(" | ")}); only "if false" is allowed (#224)`,
      );
    } else ok(`${firestore.rules} present, deny-all`);
  }
  const indexes = readJson(firestore.indexes ?? "firestore.indexes.json");
  if (indexes && !Array.isArray(indexes.indexes)) fail("firestore indexes file must contain an `indexes` array");
  else if (indexes) ok(`${firestore.indexes} valid`);
}

// --- No non-secret Firebase params (#115) --------------------------------
// `firebase deploy` in CI is non-interactive: a defineString/defineInt/... param without a
// value in a committed .env file stops the deploy ("have no value for ..."). Runtime
// switches belong in the runtime_config flags (ADR 0012); secrets use defineSecret.
{
  const fnSource = readFileSync(path.join(root, "artifacts/api-server/src/function.ts"), "utf8").replace(/\/\/.*$/gm, "");
  const params = [...fnSource.matchAll(/\bdefine(String|Int|Float|Boolean|List)\s*\(\s*["']([^"']+)/g)].map((m) => m[2]);
  if (params.length > 0)
    fail(
      `function.ts defines non-secret params (${params.join(", ")}): CI deploys can't answer their prompt; use a runtime_config flag (ADR 0012)`,
    );
  else ok("function.ts uses no non-secret params (only defineSecret)");
}

// --- Storage rules: deny-all (ADR 0019, #105) ----------------------------
// Files go through the API into private buckets; no client may use the Storage SDK.
const storage = config.storage;
if (!storage || Array.isArray(storage)) {
  fail("firebase.json: expected a single `storage` object with deny-all rules (ADR 0019, #105)");
} else {
  const storageRules = path.join(root, storage.rules ?? "");
  if (!storage.rules || !existsSync(storageRules)) {
    fail(`storage.rules file ${storage.rules ?? "(not set)"} is missing`);
  } else {
    const source = readFileSync(storageRules, "utf8").replace(/\/\/.*$/gm, "");
    const allows = [...source.matchAll(/\ballow\b[^;]*;/g)].map((m) => m[0].replace(/\s+/g, " "));
    if (!/rules_version\s*=\s*'2'/.test(source)) {
      fail(`${storage.rules} must declare rules_version = '2'`);
    } else if (allows.length === 0) {
      fail(`${storage.rules} has no allow statement (expected an explicit deny-all: allow read, write: if false;)`);
    } else if (allows.some((a) => !/:\s*if\s+false\s*;$/.test(a))) {
      fail(
        `${storage.rules} grants client access (${allows.filter((a) => !/:\s*if\s+false\s*;$/.test(a)).join(" | ")}); only "if false" is allowed (ADR 0019)`,
      );
    } else ok(`${storage.rules} present, deny-all`);
  }
}
// ADR 0019 §5 amendment: no Firebase Storage bucket exists, so the production deploy must
// not target `storage` (it fails with "Firebase Storage has not been set up").
{
  const deploy = readFileSync(path.join(root, ".github/workflows/_deploy.yml"), "utf8");
  // The targets are a literal `--only a,b` or, since #225, built in the step's `only="..."`.
  const only = [...deploy.matchAll(/(?:--only\s+|\bonly=")([^\s"\\]+)/g)].map((m) => m[1]);
  if (only.some((targets) => targets.split(",").includes("storage"))) {
    fail("_deploy.yml deploys `storage`, but the project has no Firebase Storage bucket (ADR 0019 §5 amendment)");
  } else ok("_deploy.yml does not deploy Storage rules (no Firebase Storage bucket, ADR 0019)");
}
// --- Trigger Email, installed as code (#225, ADR 0011) ----------------------
// firebase.json pins the extension's version; the committed params file holds only the
// fixed settings (an allow-list). Credentials, the sender and the SMTP login come from the
// deploy job (extensions/firestore-send-email.env.<project>), so they never appear here.
// An empty `"extensions": {}` is allowed too: that is how the runbook removes it (rollback). Keep the key:
// the CLI skips extensions with no error when it is missing, and the instance would stay installed.
{
  const extensions = config.extensions ?? {};
  const names = Object.keys(extensions);
  const ref = extensions["firestore-send-email"];
  if (names.length === 0) ok("no extension listed (Trigger Email not installed as code)");
  else if (names.length !== 1 || !ref) {
    fail(`firebase.json extensions may list only firestore-send-email (got ${names.join(", ")}, #225)`);
  } else if (!/^firebase\/firestore-send-email@\d+\.\d+\.\d+$/.test(ref)) {
    fail(
      `firebase.json extensions.firestore-send-email must pin an exact version (firebase/firestore-send-email@x.y.z), got ${ref}`,
    );
  } else {
    ok(`Trigger Email pinned: ${ref}`);
    const paramsFile = "extensions/firestore-send-email.env";
    const file = path.join(root, paramsFile);
    if (!existsSync(file)) fail(`${paramsFile} is missing (#225)`);
    else {
      const entries = readFileSync(file, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => {
          const eq = line.indexOf("=");
          return eq === -1 ? [line, undefined] : [line.slice(0, eq).trim(), line.slice(eq + 1).trim()];
        });
      // MAIL_COLLECTION must be the collection the relay writes (src/lib/email/mail-queue.ts).
      const queueSource = readFileSync(path.join(root, "artifacts/api-server/src/lib/email/mail-queue.ts"), "utf8");
      const relayCollection = /MAIL_COLLECTION\s*=\s*"([^"]+)"/.exec(queueSource)?.[1];
      const expected = {
        DATABASE: config.firestore?.database ?? "(default)",
        DATABASE_REGION: "eur3",
        AUTH_TYPE: "UsernamePassword",
        MAIL_COLLECTION: relayCollection ?? "mail",
        TEMPLATES_COLLECTION: "mail_templates",
        TTL_EXPIRE_TYPE: "day",
        TTL_EXPIRE_VALUE: "7",
      };
      // Allow-list: anything else (credentials, account values, USERS_COLLECTION, TLS_OPTIONS...) is refused.
      const unexpected = entries.filter(([key]) => !(key in expected)).map(([key]) => key);
      const params = Object.fromEntries(entries);
      const wrong = Object.entries(expected).filter(([key, value]) => params[key] !== value);
      if (unexpected.length > 0)
        fail(
          `${paramsFile} may only set ${Object.keys(expected).join(", ")}; found ${unexpected.join(", ")}. Account values are written per project by the deploy job, secrets stay in Secret Manager (#225)`,
        );
      else if (wrong.length > 0)
        fail(`${paramsFile}: expected ${wrong.map(([k, v]) => `${k}=${v} (got ${params[k] ?? "unset"})`).join(", ")} (ADR 0011)`);
      else ok(`${paramsFile} sets exactly the ADR 0011 settings (database, region, collections, 7-day TTL), nothing else`);
    }
  }
  if (existsSync(path.join(root, "extensions/firestore-send-email.secret.local")))
    fail("extensions/firestore-send-email.secret.local must not exist: the SMTP key lives in Secret Manager (#225)");
}

// --- No environment-specific values committed ----------------------------
if (existsSync(path.join(root, ".firebaserc"))) {
  const rc = readJson(".firebaserc");
  if (rc?.projects && Object.keys(rc.projects).length > 0) {
    fail(".firebaserc pins project IDs; project IDs must come from GitHub Environment variables (GCP_PROJECT_ID)");
  }
}

if (errors.length > 0) {
  console.error(`\n✖ Firebase configuration invalid:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  process.exit(1);
}
console.log("\n✔ Firebase configuration valid");
// firebase-functions/admin may keep handles open; exit explicitly.
process.exit(0);
