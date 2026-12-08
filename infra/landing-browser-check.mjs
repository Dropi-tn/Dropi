// Browser regression test for the landing page (no extra dependencies: Chrome
// DevTools Protocol over Node 22's global WebSocket). Loads the page in
// headless Chrome, fails on any uncaught JS exception, submits the waitlist
// form like a user and requires a POST /api/waitlist to be sent.
//
//   node infra/landing-browser-check.mjs http://127.0.0.1:5000/ someone@example.com
//
// Guards against the regression where removed markup made the inline script
// throw, so the form fell back to a native GET and signups were lost.
// Also checks, in FR/EN/AR and with JavaScript disabled, that the waitlist copy
// says the email is stored (#87: the old fallback claimed nothing was saved).
// Also fails on any Content-Security-Policy violation, including Report-Only
// ones (#79), so a stale inline-script hash in firebase.json is caught here.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const url = process.argv[2], email = process.argv[3] ?? "browser-check@example.com";
if (!url) { console.error("usage: landing-browser-check.mjs URL [email]"); process.exit(2); }
const chromeBin = process.env.CHROME_BIN ?? "google-chrome";
const port = 9333;
const profile = mkdtempSync(path.join(tmpdir(), "landing-check-"));
const chrome = spawn(chromeBin, ["--headless=new", `--remote-debugging-port=${port}`, "--no-first-run", "--no-sandbox",
  `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets; for (let i = 0; i < 100; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); break; } catch { await sleep(200); } }
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map(); const exceptions = []; const requests = [];
ws.onmessage = (e) => { const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") exceptions.push(m.params.exceptionDetails.exception?.description?.split("\n")[0]);
  if (m.method === "Network.requestWillBeSent") requests.push(`${m.params.request.method} ${new URL(m.params.request.url).pathname}`); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Network.enable"); await send("Page.enable");
// Record CSP violations (enforced and Report-Only) before any page script runs.
await send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__cspViolations = [];
  document.addEventListener("securitypolicyviolation", (e) => window.__cspViolations.push(e.violatedDirective + " " + (e.blockedURI || "inline")));` });
await send("Page.navigate", { url }); await sleep(2500);
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result.result.value;
await evalJs(`document.getElementById("email").value=${JSON.stringify(email)}; document.getElementById("waitlist-form").requestSubmit(); true`);
await sleep(3000);
const state = await evalJs(`({ message: document.getElementById("form-message").textContent, search: location.search, lang: document.documentElement.lang })`);
await evalJs(`document.querySelector('[data-lang="ar"]').click(); true`); await sleep(300);
const ar = await evalJs(`({ dir: document.documentElement.dir, title: document.title })`);
// Waitlist copy must say the signup is stored, never that nothing is sent or saved (#87).
const FALSE_COPY = /ni enregistr|won’t be sent or saved|يتخزّن|ما يتبعت/;
const STORED = { fr: "enregistrée dans la liste d’attente", en: "saved to the Dropi waitlist", ar: "سيُحفظ تسجيلك" };
const readCopy = () => evalJs(`[document.querySelector('[data-i18n="waitCopy"]').textContent, document.getElementById("form-note").textContent].join(" ")`);
const copyIssues = [];
const checkCopy = (where, lang, text) => {
  if (!text.includes(STORED[lang])) copyIssues.push(`${where}: missing "${STORED[lang]}"`);
  if (FALSE_COPY.test(text)) copyIssues.push(`${where}: false "nothing is stored" copy`);
};
for (const lang of ["ar", "en", "fr"]) {
  await evalJs(`document.querySelector('[data-lang="${lang}"]').click(); true`); await sleep(300);
  checkCopy(lang, lang, await readCopy());
}
// CSP violations so far (#79); read before the no-JS navigation resets the page.
const cspViolations = [...(await evalJs(`window.__cspViolations`))];
// Visitors without JavaScript (and crawlers/link previews) see the static French markup.
await send("Emulation.setScriptExecutionDisabled", { value: true });
await send("Page.navigate", { url }); await sleep(1500);
checkCopy("no-js", "fr", await readCopy());
// No visible control may be inert (#196): every visible in-page link targets a visible
// element, and no visible button is a calculator opener without a handler.
await send("Emulation.setScriptExecutionDisabled", { value: false });
await send("Page.navigate", { url }); await sleep(2000);
const inert = await evalJs(`(() => {
  const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const issues = [];
  for (const a of document.querySelectorAll('a[href^="#"]')) {
    const id = a.getAttribute("href").slice(1);
    if (visible(a) && id && !visible(document.getElementById(id))) issues.push("link to hidden or missing #" + id);
  }
  for (const b of document.querySelectorAll("[data-open-calculator]")) if (visible(b)) issues.push("visible calculator button without a handler");
  return issues;
})()`);
copyIssues.push(...inert);
cspViolations.push(...(await evalJs(`window.__cspViolations`)));
console.log(JSON.stringify({ exceptions, apiRequests: requests.filter((r) => r.includes("/api/")), state, ar, copyIssues, cspViolations }, null, 1));
chrome.kill();
const ok = exceptions.length === 0 && requests.includes("POST /api/waitlist") && state.search === "" && copyIssues.length === 0 && cspViolations.length === 0;
if (!ok) console.error("::error::Landing page browser check failed (JS exception, the waitlist form did not POST to /api/waitlist, wrong stored-data copy, an inert control or a CSP violation)");
else console.log("Landing page browser check passed");
process.exit(ok ? 0 : 1);
