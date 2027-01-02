// End-to-end check of phone sign-in in the customer app (#133), in headless Chrome
// over the DevTools Protocol (no extra dependencies; the landing page moved to Playwright in e2e/, #71).
// Runs under `firebase emulators:exec --only auth,hosting,functions` (offline
// "demo-dropi" project): the app on localhost uses the Auth emulator, and the SMS
// code is read from the emulator's REST API. Moves to Playwright with #71.
//
//   node infra/app-browser-check.mjs http://127.0.0.1:5000
//
// Checks: landing "sign in" link -> /app/sign-in; invalid number refused; sign-in
// with number + code creates the account (POST /api/v1/me 201) and shows it;
// the session survives a reload (GET /api/v1/me 200); sign-out; ar is RTL with
// the number kept LTR; en copy. Email (ADR 0016): account creation -> one-time
// phone verification (a number already used is refused) -> home; sign-out, then
// email sign-in again lands home with no code. No uncaught JS exception anywhere.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (!base) {
  console.error("usage: app-browser-check.mjs BASE_URL");
  process.exit(2);
}
const AUTH_EMULATOR = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:9099"}`;
const chromeBin = process.env.CHROME_BIN ?? "google-chrome";
const port = 9334;
const profile = mkdtempSync(path.join(tmpdir(), "app-check-"));
const chrome = spawn(
  chromeBin,
  [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-sandbox",
    "--lang=fr-FR",
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let targets;
for (let i = 0; i < 100; i++) {
  try {
    targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    break;
  } catch {
    await sleep(200);
  }
}
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let onPaused = null; // set by the support-contact step (Fetch interception)
let id = 0;
const pending = new Map();
const exceptions = [];
const responses = [];
const reqs = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
  if (m.method === "Runtime.exceptionThrown")
    exceptions.push(m.params.exceptionDetails.exception?.description?.split("\n")[0] ?? m.params.exceptionDetails.text);
  if (m.method === "Fetch.requestPaused") onPaused?.(m.params);
  if (m.method === "Network.requestWillBeSent") reqs.set(m.params.requestId, m.params.request.method);
  if (m.method === "Network.responseReceived") {
    const u = new URL(m.params.response.url);
    if (u.pathname.startsWith("/api/"))
      responses.push(`${reqs.get(m.params.requestId)} ${u.pathname} ${m.params.response.status}`);
  }
};
const send = (method, params = {}) =>
  new Promise((r) => {
    const i = ++id;
    pending.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const evalJs = async (expr) =>
  (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result.result?.value;
const text = () => evalJs(`document.querySelector("main")?.innerText ?? ""`);
async function waitFor(expr, what, ms = 15000) {
  for (let t = 0; t < ms; t += 200) {
    if (await evalJs(expr)) return;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}; page says: ${JSON.stringify(await text())}`);
}
async function goto(url) {
  await send("Page.navigate", { url });
  await sleep(300);
}
async function type(selector, value) {
  await evalJs(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.select?.(); return true })()`,
  );
  await send("Input.insertText", { text: value }); // real input events, so React sees them
}
const click = (selector) => evalJs(`document.querySelector(${JSON.stringify(selector)}).click(), true`);

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`  ${ok ? "✔" : "✘"} ${name}${ok ? "" : ` ${detail}`}`);
  if (!ok) failures.push(name);
};
const randomNational = (first) => `${first}${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const display = (n) => `+216 ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5)}`;
const national = randomNational(2);
const e164 = `+216${national}`;
const shown = display(national);
async function smsCode(number) {
  for (let i = 0; i < 25; i++) {
    const { verificationCodes = [] } = await (
      await fetch(`${AUTH_EMULATOR}/emulator/v1/projects/demo-dropi/verificationCodes`)
    ).json();
    const code = verificationCodes.filter((c) => c.phoneNumber === number).at(-1)?.code;
    if (code) return code;
    await sleep(200);
  }
  throw new Error(`the Auth emulator has no verification code for ${number}`);
}

try {
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.enable");
  // CSP violations (#79; enforced since #359), kept in sessionStorage across navigations.
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.addEventListener("securitypolicyviolation", (e) => {
    const all = JSON.parse(sessionStorage.getItem("cspViolations") || "[]");
    all.push(e.violatedDirective + " " + (e.blockedURI || "inline"));
    sessionStorage.setItem("cspViolations", JSON.stringify(all));
  });`,
  });

  // 1. The landing page links to sign-in.
  await goto(`${base}/`);
  await waitFor(`!!document.querySelector('a.nav-login')`, "the landing sign-in link");
  check(
    "landing links to /app/sign-in",
    (await evalJs(`document.querySelector('a.nav-login').getAttribute('href')`)) === "/app/sign-in",
  );
  await click('[data-lang="fr"]'); // the language chosen on the landing page carries over to the app
  await click("a.nav-login");
  await waitFor(`location.pathname === "/app/sign-in" && !!document.querySelector("#phone")`, "the phone form");
  check(
    "sign-in page in French (language from the landing page)",
    (await text()).includes("Connexion"),
    JSON.stringify(await text()),
  );
  await sleep(500);
  check("no support contact while support_phone is unset", !(await evalJs(`!!document.querySelector('footer a[href^="tel:"]')`)));

  // 2. Invalid number: refused in the browser, no SMS requested.
  await type("#phone", "1234");
  await click("form button[type=submit]");
  await waitFor(`!!document.querySelector('[role=alert]')`, "the invalid-number message");
  check("invalid number refused", (await evalJs(`document.querySelector('[role=alert]').innerText`)).includes("8 chiffres"));

  // 3. Number -> SMS code (from the Auth emulator) -> account created.
  await type("#phone", `${national.slice(0, 2)} ${national.slice(2, 5)} ${national.slice(5)}`);
  await click("form button[type=submit]");
  await waitFor(`!!document.querySelector("#code")`, "the code form");
  check("code screen shows the number", (await text()).includes(shown));
  check("resend is on a countdown", /Renvoyer le code dans \d+ s/.test(await text()));
  const code = await smsCode(e164);
  await type("#code", code === "000000" ? "111111" : "000000"); // a wrong code first
  await waitFor(`!!document.querySelector('[role=alert]')`, "the wrong-code message");
  check("wrong code refused", (await evalJs(`document.querySelector('[role=alert]').innerText`)).includes("Code incorrect"));
  await type("#code", code); // six digits submit by themselves (paste / autofill)
  await waitFor(
    `["/app", "/app/"].includes(location.pathname) && document.querySelector("main").innerText.includes("Connecté avec")`,
    "the signed-in home",
  );
  check("signed-in home shows the number", (await text()).includes(shown));
  check("account created (POST /api/v1/me 201)", responses.includes("POST /api/v1/me 201"), JSON.stringify(responses));

  // 4. The session survives a reload; the API recognises the account.
  responses.length = 0;
  await goto(`${base}/app`);
  await waitFor(`document.querySelector("main")?.innerText.includes("Connecté avec")`, "the home after reload");
  check("still signed in after reload (GET /api/v1/me 200)", responses.includes("GET /api/v1/me 200"), JSON.stringify(responses));
  await goto(`${base}/app/sign-in`);
  await waitFor(`["/app", "/app/"].includes(location.pathname)`, "the redirect of a signed-in user away from sign-in");
  check("signed-in user is sent home from /app/sign-in", true);

  // 5. Arabic: right-to-left, number still left-to-right.
  await evalJs(`[...document.querySelectorAll('header [aria-pressed]')].find((b) => b.textContent === "عربي").click(), true`);
  await waitFor(`document.documentElement.dir === "rtl"`, "dir=rtl");
  check("ar is right-to-left", (await evalJs(`document.documentElement.lang`)) === "ar");
  check("ar text, number isolated LTR", (await evalJs(`document.querySelector("main").textContent`)).includes(`⁦${shown}⁩`));

  // 6. Sign out (in English), from the account page.
  await evalJs(`[...document.querySelectorAll('header [aria-pressed]')].find((b) => b.textContent === "EN").click(), true`);
  await waitFor(`document.documentElement.dir === "ltr"`, "dir=ltr");
  await goto(`${base}/app/account`);
  await waitFor(`document.querySelector("main")?.innerText.includes("Sign out")`, "the English account page");
  await evalJs(`[...document.querySelectorAll("main button")].find((b) => b.textContent === "Sign out").click(), true`);
  await waitFor(`document.querySelector("main").innerText.includes("Sign in or create an account")`, "the signed-out home");
  check("signed out", true);

  // 7. Email account (ADR 0016): create -> verify a phone once -> home.
  const email = `check-${Date.now()}@example.com`,
    password = "correct-horse-1";
  await evalJs(`[...document.querySelectorAll('header [aria-pressed]')].find((b) => b.textContent === "FR").click(), true`);
  await goto(`${base}/app/sign-in`);
  await waitFor(`!!document.querySelector("#tab-email")`, "the sign-in methods");
  check("Google button offered", (await text()).includes("Continuer avec Google"));
  await click("#tab-email");
  await waitFor(`!!document.querySelector("#email")`, "the email form");
  await evalJs(
    `[...document.querySelectorAll("main button")].find((b) => b.textContent.startsWith("Pas de compte")).click(), true`,
  );
  await type("#email", email);
  await type("#password", "short");
  await click("form button[type=submit]");
  await waitFor(`!!document.querySelector('[role=alert]')`, "the weak-password message");
  check("short password refused", (await evalJs(`document.querySelector('[role=alert]').innerText`)).includes("8 caractères"));
  await type("#password", password);
  await click("form button[type=submit]");
  await waitFor(`location.pathname === "/app/verify-phone" && !!document.querySelector("#phone")`, "the phone verification page");
  check("new email account must verify a phone", (await text()).includes("Vérifiez votre numéro"));
  // A number that already belongs to the first account is refused.
  await type("#phone", national);
  await click("form button[type=submit]");
  await waitFor(`!!document.querySelector("#code")`, "the code form (number in use)");
  await type("#code", await smsCode(e164));
  await waitFor(`!!document.querySelector('[role=alert]')`, "the number-in-use message");
  const inUse = await evalJs(`document.querySelector('[role=alert]').innerText`);
  check("number of another account refused", inUse.includes("déjà lié"), JSON.stringify(inUse));
  const national2 = randomNational(5),
    e1642 = `+216${national2}`;
  await type("#phone", national2);
  await click("form button[type=submit]");
  await waitFor(`!!document.querySelector("#code")`, "the code form");
  responses.length = 0;
  await type("#code", await smsCode(e1642));
  await waitFor(
    `["/app", "/app/"].includes(location.pathname) && document.querySelector("main").innerText.includes("Connecté avec")`,
    "the home of the email account",
  );
  check("email account home shows the verified number", (await text()).includes(display(national2)));
  check("email account created (POST /api/v1/me 201)", responses.includes("POST /api/v1/me 201"), JSON.stringify(responses));
  await goto(`${base}/app/account`);
  await waitFor(`document.querySelector("main")?.innerText.includes("Se déconnecter")`, "the account page");
  await evalJs(`[...document.querySelectorAll("main button")].find((b) => b.textContent === "Se déconnecter").click(), true`);
  await waitFor(`document.querySelector("main").innerText.includes("Se connecter ou créer un compte")`, "signed out");

  // 8. Email sign-in again: straight home, no SMS code.
  await goto(`${base}/app/sign-in`);
  await waitFor(`!!document.querySelector("#tab-email")`, "the sign-in methods");
  await click("#tab-email");
  await waitFor(`!!document.querySelector("#email")`, "the email form");
  await type("#email", email);
  await type("#password", "wrong-password-1");
  await click("form button[type=submit]");
  await waitFor(`!!document.querySelector('[role=alert]')`, "the wrong-password message");
  check("wrong password refused", (await evalJs(`document.querySelector('[role=alert]').innerText`)).includes("incorrect"));
  await type("#password", password);
  await click("form button[type=submit]");
  await waitFor(
    `["/app", "/app/"].includes(location.pathname) && document.querySelector("main").innerText.includes("Connecté avec")`,
    "the home after email sign-in",
  );
  check("email sign-in again needs no code", (await text()).includes(display(national2)));

  // 8. Support contact (#167): with support_phone set (GET /api/v1/config stubbed in the
  // browser), the footer offers a call and a WhatsApp link in fr, ar and en.
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/v1/config*" }] });
  onPaused = (p) =>
    void send("Fetch.fulfillRequest", {
      requestId: p.requestId,
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(
        JSON.stringify({
          booking: false,
          onlinePayment: false,
          shopCod: false,
          liveMap: false,
          pilotCities: [],
          supportPhone: "+21671000000",
          supportWhatsapp: true,
        }),
      ).toString("base64"),
    });
  for (const [lang, label, words] of [
    ["fr", "FR", "Appelez le"],
    ["ar", "عربي", "كلمنا"],
    ["en", "EN", "Call"],
  ]) {
    await goto(`${base}/app`);
    await waitFor(`!!document.querySelector('header [aria-pressed]')`, "the header");
    await evalJs(
      `[...document.querySelectorAll('header [aria-pressed]')].find((b) => b.textContent === ${JSON.stringify(label)}).click(), true`,
    );
    await waitFor(
      `!!document.querySelector('footer a[href="tel:+21671000000"]') && document.documentElement.lang === ${JSON.stringify(lang)}`,
      `the ${lang} support link`,
    );
    const footer = await evalJs(`document.querySelector("footer").textContent`);
    check(`support contact in ${lang}`, footer.includes(words) && footer.includes("+216 71 000 000"), JSON.stringify(footer));
    check(
      `WhatsApp link in ${lang}`,
      await evalJs(`document.querySelector('footer a[href="https://wa.me/21671000000"]')?.rel === "noopener noreferrer"`),
    );
  }
  await send("Fetch.disable");
  // The emulators run on local origins the production policy rightly does not allow.
  const csp = (await evalJs(`JSON.parse(sessionStorage.getItem("cspViolations") || "[]")`)).filter(
    (v) => !/\/\/(127\.0\.0\.1|localhost)[:/]/.test(v),
  );
  check("no CSP violations on /app", csp.length === 0, JSON.stringify(csp));
} catch (err) {
  check("flow completed", false, String(err.message ?? err));
}

check("no uncaught JS exceptions", exceptions.length === 0, JSON.stringify(exceptions));
chrome.kill();
if (failures.length) {
  console.error(`::error::Customer app sign-in check failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("Customer app sign-in check passed");
process.exit(0);
