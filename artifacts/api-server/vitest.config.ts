import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    env: { LOG_LEVEL: "silent" },
    // Integration tests share one database: run files one after another.
    fileParallelism: false,
    // Integration tests load the whole app in `beforeAll`. The first file of a run also pays for
    // compiling it, while the web and courier suites use the same CI runner: over the default
    // 10 s now and then (#628). Later files take well under a second.
    hookTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/index.ts"],
    },
  },
});
