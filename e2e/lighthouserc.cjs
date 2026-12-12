// Lighthouse CI budgets for the landing page (#45), against the Hosting emulator,
// never production. Lighthouse's default is a phone (Moto G-class, simulated slow 4G),
// which is the "mobile" in the budget:
//
//   firebase emulators:exec --project demo-dropi --only auth,hosting,functions \
//     "pnpm --filter @workspace/e2e run lighthouse"
//
// Three runs; the median run is asserted, so one noisy run on a shared CI runner
// neither fails nor rescues the build. Reports go to lighthouse-report/ (uploaded by CI),
// never to Lighthouse's public temporary storage. Uses the installed Chrome (CHROME_PATH,
// default google-chrome), like the Playwright suite, so no browser is downloaded.
const baseURL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:5000").replace(/\/+$/, "");

module.exports = {
  ci: {
    collect: {
      // The landing page, and the tracking page (#162) with a token the emulator does not
      // know: it renders the "link not found" view, the same shell and JS as a real parcel.
      url: [`${baseURL}/`, `${baseURL}/t/lighthouseUnknownToken0`],
      numberOfRuns: 3,
      chromePath: process.env.CHROME_PATH ?? "google-chrome",
      settings: {
        chromeFlags: "--headless=new --no-sandbox",
        // The emulator serves the built site uncompressed and over HTTP; production
        // (Firebase Hosting CDN) compresses and redirects to HTTPS, so don't score that here.
        skipAudits: ["uses-text-compression", "is-on-https", "redirects-http"],
      },
    },
    assert: {
      assertMatrix: [
        {
          matchingUrlPattern: "^(?!.*/t/).*$",
          assertions: {
            "categories:accessibility": ["error", { minScore: 0.95, aggregationMethod: "median-run" }],
            "categories:performance": ["error", { minScore: 0.85, aggregationMethod: "median-run" }],
          },
        },
        {
          // #162: Lighthouse mobile >= 90 for the recipient's page.
          matchingUrlPattern: "/t/",
          assertions: {
            "categories:accessibility": ["error", { minScore: 0.95, aggregationMethod: "median-run" }],
            "categories:performance": ["error", { minScore: 0.9, aggregationMethod: "median-run" }],
          },
        },
      ],
    },
    upload: {
      target: "filesystem",
      outputDir: "lighthouse-report",
    },
  },
};
