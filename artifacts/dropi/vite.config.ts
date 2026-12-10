import path from "path";
import { defineConfig } from "vite";

// The landing page is static (index.html with inline CSS, ADR 0013) and one
// framework-free module, src/landing.ts (#124); Vite bundles it into dist/public. The React apps live in
// artifacts/web. PORT and BASE_PATH are optional (Replit's dev server sets them).
const port = Number(process.env.PORT ?? 5173);

export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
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
