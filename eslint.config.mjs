// ESLint flat config for the monorepo (#68). Run with `pnpm run lint`.
// Formatting is Prettier's job (`pnpm run format:check`), not ESLint's.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/dist-*/**",
      "**/generated/**", // Orval output (lib/api-zod, lib/api-client-react)
      "artifacts/mockup-sandbox/**", // design canvas, never deployed
      "e2e/test-results/**",
      "e2e/playwright-report/**",
      ".local/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node }, ecmaVersion: "latest", sourceType: "module" },
    rules: {
      // `_`-prefixed names are intentionally unused (fixtures, destructuring).
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  {
    // Browser code: the landing page module and the React apps.
    files: ["artifacts/dropi/src/**", "artifacts/web/src/**", "lib/ui/src/**"],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ["artifacts/web/src/**/*.{ts,tsx}", "lib/ui/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    // The API: a forgotten `await` loses errors and breaks transactions (#68).
    files: ["artifacts/api-server/src/**/*.ts"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { arguments: false } }],
    },
  },
);
