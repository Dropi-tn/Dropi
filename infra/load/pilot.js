// k6 load test of the pilot paths (#182): waitlist, quote + book, tracking, and the
// public reference data, against ONE API instance (infra/load/run.sh starts the built
// Express app with the production pool size) and the Auth emulator. Runs ONLY on a
// throwaway Postgres seeded with infra/load/seed.sql (decision of 2026-12-08 in #182),
// never production:
//
//   firebase emulators:exec --project demo-dropi --only auth "bash infra/load/run.sh"
//
// Target load (pilot): about 10 requests per second in total for 2 minutes, well above
// the expected pilot traffic (a few hundred bookings a day). Pass: p95 < 800 ms,
// fewer than 1 % failed requests, more than 99 % of checks passing.
//
// Rate limits are per IP; behind the trusted local proxy each request sends its own
// X-Forwarded-For, so the test measures the API, not the limiter (production Hosting
// replaces client-supplied X-Forwarded-For values).
/* global __ENV, __VU, __ITER -- k6 runtime globals */
import http from "k6/http";
import { check, fail } from "k6";

const BASE = __ENV.BASE_URL || "http://127.0.0.1:8787";
const AUTH = __ENV.AUTH_EMULATOR || "http://127.0.0.1:9099";
const USERS = Number(__ENV.USERS || 20);
const DURATION = __ENV.DURATION || "2m";
const TRACKING_TOKEN = "LoadTestTrackingTok_A1"; // seeded by infra/load/seed.sql
// Tomorrow in Tunis (UTC+1, no daylight saving): the day seed.sql opens slots on.
const TOMORROW = new Date(Date.now() + 3600e3 + 86400e3).toISOString().slice(0, 10);
const SLOTS = `/api/v1/slots?zone=lt-a&date=${TOMORROW}`;

// No remote module: a random UUID v4 for Idempotency-Key and unique e-mails.
const uuidv4 = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });

const rate = (perSecond, exec) => ({
  executor: "constant-arrival-rate",
  rate: perSecond,
  timeUnit: "1s",
  duration: DURATION,
  preAllocatedVUs: 10,
  maxVUs: 40,
  exec,
});

export const options = {
  scenarios: {
    browse: rate(4, "browse"),
    track: rate(3, "track"),
    book: rate(2, "book"),
    waitlist: rate(1, "waitlist"),
  },
  thresholds: {
    http_req_duration: ["p(95)<800"],
    http_req_failed: ["rate<0.01"],
    checks: ["rate>0.99"],
    "http_req_duration{scenario:book}": ["p(95)<800"],
  },
  setupTimeout: "120s",
};

// A different client address per request (see the header comment).
const ip = () => `10.${(Math.random() * 255) | 0}.${(Math.random() * 255) | 0}.${((Math.random() * 254) | 0) + 1}`;
const json = (token) => ({
  headers: {
    "Content-Type": "application/json",
    "X-Forwarded-For": ip(),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
});

function signIn(i) {
  const phone = `+2162${String(1000000 + i * 7919).slice(-7)}`;
  const key = "?key=fake-api-key";
  const sent = http.post(
    `${AUTH}/identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode${key}`,
    JSON.stringify({ phoneNumber: phone, recaptchaToken: "ignored" }),
    json(),
  );
  if (sent.status !== 200) fail(`sendVerificationCode ${sent.status}`);
  const codes = http.get(`${AUTH}/emulator/v1/projects/demo-dropi/verificationCodes`).json("verificationCodes");
  const code = codes.filter((c) => c.phoneNumber === phone).pop();
  if (!code) fail(`no verification code for user ${i}`);
  const signedIn = http.post(
    `${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPhoneNumber${key}`,
    JSON.stringify({ sessionInfo: sent.json("sessionInfo"), code: code.code }),
    json(),
  );
  if (signedIn.status !== 200) fail(`signInWithPhoneNumber ${signedIn.status}`);
  return signedIn.json("idToken");
}

// Signs in USERS customers, provisions them and gives each a pickup address. The recipient
// is typed on each booking (`dropoff`, ADR 0025 / #462): saved addresses hold no contact since #473.
export function setup() {
  const slots = http.get(`${BASE}${SLOTS}`, json()).json("items");
  if (!slots || slots.length === 0) fail("no open slot: was infra/load/seed.sql applied?");
  const termsVersion = http.get(`${BASE}/api/v1/config`, json()).json("termsVersion");
  const users = [];
  for (let i = 0; i < USERS; i++) {
    const token = signIn(i);
    const me = http.post(`${BASE}/api/v1/me`, JSON.stringify({ lang: "fr" }), json(token));
    if (me.status !== 200 && me.status !== 201) fail(`POST /v1/me ${me.status}`);
    const address = (zoneCode) => {
      const res = http.post(
        `${BASE}/api/v1/addresses`,
        JSON.stringify({
          governorate: "Tunis",
          landmark: "Load test",
          zoneCode,
        }),
        json(token),
      );
      if (res.status !== 201) fail(`POST /v1/addresses ${res.status} ${res.body}`);
      return res.json("id");
    };
    users.push({ token, pickup: address("lt-a") });
  }
  return { users, slotIds: slots.map((s) => s.id), termsVersion };
}

export function browse() {
  for (const path of ["/api/v1/config", "/api/v1/zones", SLOTS]) {
    check(http.get(`${BASE}${path}`, json()), { [`GET ${path.split("?")[0]} 200`]: (r) => r.status === 200 });
  }
}

export function track() {
  const res = http.post(`${BASE}/api/v1/tracking`, JSON.stringify({ token: TRACKING_TOKEN }), json());
  check(res, { "POST /v1/tracking 200": (r) => r.status === 200 });
}

// The recipient of every load-test booking, in zone lt-b.
const DROPOFF = { governorate: "Tunis", landmark: "Load test", recipientName: "Load", recipientPhone: "20 123 456" };

export function book(data) {
  const user = data.users[(__VU + __ITER) % data.users.length];
  const slotId = data.slotIds[(Math.random() * data.slotIds.length) | 0];
  const quote = http.post(
    `${BASE}/api/v1/quotes`,
    JSON.stringify({
      pickupAddressId: user.pickup,
      deliveryZoneCode: "lt-b",
      size: "small",
      weightBracket: "w2",
      slotId,
    }),
    json(user.token),
  );
  if (!check(quote, { "POST /v1/quotes 201": (r) => r.status === 201 })) return;
  const params = json(user.token);
  params.headers["Idempotency-Key"] = uuidv4();
  const order = http.post(
    `${BASE}/api/v1/orders`,
    JSON.stringify({
      quoteId: quote.json("id"),
      pickupAddressId: user.pickup,
      dropoff: DROPOFF,
      slotId,
      termsVersion: data.termsVersion,
    }),
    params,
  );
  check(order, { "POST /v1/orders 201": (r) => r.status === 201 });
}

export function waitlist() {
  const res = http.post(
    `${BASE}/api/waitlist`,
    JSON.stringify({ email: `load-${uuidv4()}@example.test`, tag: "waitlist", lang: "fr" }),
    json(),
  );
  check(res, { "POST /waitlist 201": (r) => r.status === 201 });
}
