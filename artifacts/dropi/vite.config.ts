import path from "path";
import { defineConfig } from "vite";

// The landing page is static (index.html with inline CSS, ADR 0013) and one
// framework-free module, src/landing.ts (#124); Vite bundles it into dist/public. The React apps live in
// artifacts/web. PORT and BASE_PATH are optional (Replit's dev server sets them).
// terms.html and privacy.html are script-free pages: the terms of service at /terms (#150)
// and the privacy notice at /privacy (#84).
const port = Number(process.env.PORT ?? 5173);

export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: path.resolve(import.meta.dirname, "index.html"),
        terms: path.resolve(import.meta.dirname, "terms.html"),
        privacy: path.resolve(import.meta.dirname, "privacy.html"),
      },
    },
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
