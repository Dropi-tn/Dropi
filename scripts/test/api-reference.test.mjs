import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { OUTPUT, render, SPEC, typeOf } from "../api-reference.mjs";

// API reference generator (#195).

test("the committed reference matches the spec", () => {
  const root = new URL("../../", import.meta.url);
  const expected = render(parse(readFileSync(new URL(SPEC, root), "utf8")));
  assert.equal(readFileSync(new URL(OUTPUT, root), "utf8"), expected, "run `pnpm run docs:api`");
});

test("typeOf renders refs, arrays, nullable types, enums and maps", () => {
  assert.equal(typeOf({ $ref: "#/components/schemas/Zone" }), "[Zone](#zone)");
  assert.equal(typeOf({ type: "array", items: { type: "string" } }), "string[]");
  assert.equal(typeOf({ type: ["string", "null"], format: "date-time" }), "string (date-time) \\| null (date-time)");
  assert.equal(typeOf({ type: "string", enum: ["a", "b"] }), "`a`, `b`");
  assert.equal(typeOf({ type: "object", additionalProperties: { type: "string" } }), "map of string");
});

test("deprecated operations and auth are shown", () => {
  const md = render({
    info: { version: "1" },
    paths: {
      "/old": { get: { operationId: "old", deprecated: true, responses: { 200: { description: "ok" } } } },
      "/v1/me": { get: { operationId: "me", security: [{ bearerAuth: [] }], responses: { 200: { description: "ok" } } } },
    },
    components: { schemas: {} },
  });
  assert.match(md, /### `GET \/api\/old` \*\*\(deprecated\)\*\*/);
  assert.match(md, /Operation: `me` .* Auth: Firebase ID token/);
});
