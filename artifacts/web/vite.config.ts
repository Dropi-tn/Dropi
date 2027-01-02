import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { linguiCatalogs } from "@workspace/i18n/vite";

// One Vite app with one HTML entry per surface (ADR 0013): the customer app at
// /app, the ops console at /ops (#141), the tracking page at /t (#162, ADR 0023) and the
// unsubscribe page at /u (#229, plain DOM like /t).
// Builds into dist/; scripts/assemble-hosting.mjs merges it with the landing page.
// No PORT/BASE_PATH needed (unlike the Replit template).
const root = import.meta.dirname;

export default defineConfig({
  root,
  base: "/",
  plugins: [linguiCatalogs(), react(), tailwindcss()],
  build: {
    outDir: path.join(root, "dist"),
    emptyOutDir: true,
    // Hashed bundles live apart from the landing page's files, cached as immutable.
    assetsDir: "web-assets",
    // dist/.vite/manifest.json, read by scripts/check-tracking-budget.mjs (not deployed: Hosting ignores dot folders).
    manifest: true,
    rollupOptions: {
      input: {
        app: path.join(root, "app/index.html"),
        ops: path.join(root, "ops/index.html"),
        // The tracking page (ADR 0023): no React, budget 50 KB gzip (scripts/check-tracking-budget.mjs).
        t: path.join(root, "t/index.html"),
        // The unsubscribe page (#229): no React, no Firebase, opened from optional emails.
        u: path.join(root, "u/index.html"),
      },
    },
  },
  server: {
    // Local development: proxy /api to the local API server (pnpm --filter @workspace/api-server run dev).
    proxy: { "/api": process.env.API_ORIGIN ?? "http://127.0.0.1:8080" },
  },
});
