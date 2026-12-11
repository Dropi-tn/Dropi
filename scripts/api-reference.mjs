#!/usr/bin/env node
// API reference generated from the contract (#195, ADR 0004): lib/api-spec/openapi.yaml
// -> docs/api/reference.md. Deterministic Markdown, committed, so it is published with
// the repository and reviewed in PRs.
//
//   node scripts/api-reference.mjs           write docs/api/reference.md
//   node scripts/api-reference.mjs --check   exit 1 if the committed file is stale (CI)
//
// Root shortcut: `pnpm run docs:api`. Tests: scripts/test/api-reference.test.mjs.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SPEC = "lib/api-spec/openapi.yaml";
export const OUTPUT = "docs/api/reference.md";
const METHODS = ["get", "put", "post", "patch", "delete"];

const refName = (ref) => ref.split("/").at(-1);
// GitHub heading slug of "### <Name>" (schema names are plain identifiers).
const anchor = (name) => name.toLowerCase();
const cell = (text) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();

/** Short type text for a schema: links for $ref, `T[]` for arrays, unions for type lists. */
export function typeOf(schema) {
  if (!schema) return "";
  if (schema.$ref) return `[${refName(schema.$ref)}](#${anchor(refName(schema.$ref))})`;
  if (schema.allOf) return schema.allOf.map(typeOf).join(" & ");
  if (schema.oneOf || schema.anyOf) return (schema.oneOf ?? schema.anyOf).map(typeOf).join(" \\| ");
  if (schema.enum) return schema.enum.map((v) => `\`${v}\``).join(", ");
  const types = Array.isArray(schema.type) ? schema.type : [schema.type ?? "object"];
  return types
    .map((t) => {
      if (t === "array") return `${typeOf(schema.items)}[]`;
      if (t === "object" && schema.additionalProperties && typeof schema.additionalProperties === "object")
        return `map of ${typeOf(schema.additionalProperties)}`;
      return schema.format ? `${t} (${schema.format})` : t;
    })
    .join(" \\| ");
}

function constraints(schema) {
  if (!schema || schema.$ref) return "";
  const parts = [];
  for (const [key, label] of [
    ["minimum", "min"],
    ["maximum", "max"],
    ["minLength", "min length"],
    ["maxLength", "max length"],
    ["maxItems", "max items"],
    ["pattern", "pattern"],
    ["default", "default"],
  ]) {
    if (schema[key] !== undefined) parts.push(`${label} \`${schema[key]}\``);
  }
  return parts.join(", ");
}

function operation(lines, spec, route, method, op, shared) {
  const tag = op.deprecated ? " **(deprecated)**" : "";
  lines.push(`### \`${method.toUpperCase()} /api${route}\`${tag}`, "");
  if (op.summary) lines.push(`${op.summary}.`.replace(/\.\.$/, "."), "");
  if (op.description) lines.push(op.description.trim(), "");
  const security = op.security ?? spec.security;
  const auth =
    security && security.length && Object.keys(security[0]).length ? "Firebase ID token (`Authorization: Bearer …`)" : "none";
  lines.push(`- Operation: \`${op.operationId}\` · Tag: ${(op.tags ?? []).join(", ") || "—"} · Auth: ${auth}`);

  const params = [...shared, ...(op.parameters ?? [])].map((p) => (p.$ref ? spec.components.parameters[refName(p.$ref)] : p));
  if (params.length) {
    lines.push("", "| Parameter | In | Type | Required | Notes |", "|---|---|---|---|---|");
    for (const p of params) {
      const notes = [cell(p.description), constraints(p.schema)].filter(Boolean).join("; ");
      lines.push(`| \`${p.name}\` | ${p.in} | ${typeOf(p.schema)} | ${p.required ? "yes" : "no"} | ${notes} |`);
    }
  }
  const body = op.requestBody;
  if (body) {
    const [type, media] = Object.entries(body.content)[0];
    lines.push("", `Request body (\`${type}\`${body.required ? ", required" : ""}): ${typeOf(media.schema)}`);
  }
  lines.push("", "| Status | Meaning | Body |", "|---|---|---|");
  for (const [status, raw] of Object.entries(op.responses ?? {})) {
    const res = raw.$ref ? spec.components.responses[refName(raw.$ref)] : raw;
    const media = res.content ? Object.entries(res.content)[0] : null;
    const bodyType = media ? `${typeOf(media[1].schema)} (\`${media[0]}\`)` : "—";
    lines.push(`| ${status} | ${cell(res.description)} | ${bodyType} |`);
  }
  lines.push("");
}

function schemaSection(lines, name, schema) {
  lines.push(`### ${name}`, "");
  if (schema.description) lines.push(cell(schema.description), "");
  const objects = schema.allOf ? schema.allOf : [schema];
  if (schema.allOf) lines.push(`All of: ${schema.allOf.map(typeOf).join(", ")}.`, "");
  const rows = [];
  for (const part of objects) {
    if (part.$ref || !part.properties) continue;
    const required = new Set(part.required ?? []);
    for (const [prop, s] of Object.entries(part.properties)) {
      const notes = [cell(s.description), constraints(s)].filter(Boolean).join("; ");
      rows.push(`| \`${prop}\` | ${typeOf(s)} | ${required.has(prop) ? "yes" : "no"} | ${notes} |`);
    }
  }
  if (rows.length) lines.push("| Field | Type | Required | Notes |", "|---|---|---|---|", ...rows, "");
  else if (!schema.allOf) lines.push(`Type: ${typeOf(schema)}${constraints(schema) ? ` (${constraints(schema)})` : ""}.`, "");
}

/** Markdown for a parsed OpenAPI document. Pure, for tests. */
export function render(spec) {
  const lines = [
    "# API reference",
    "",
    `<!-- Generated by scripts/api-reference.mjs from ${SPEC}. Do not edit: run \`pnpm run docs:api\`. CI fails when it is stale. -->`,
    "",
    `Contract version ${spec.info.version}. Base path \`/api\`. Conventions (errors, idempotency, pagination, money): [ADR 0006](../adr/0006-api-conventions.md) and [api-design](../architecture/api-design.md). Changes and deprecations: [CHANGELOG](CHANGELOG.md).`,
    "",
    "## Operations",
    "",
  ];
  for (const [route, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) if (item[method]) operation(lines, spec, route, method, item[method], item.parameters ?? []);
  }
  lines.push("## Schemas", "");
  for (const name of Object.keys(spec.components?.schemas ?? {}).sort())
    schemaSection(lines, name, spec.components.schemas[name]);
  return (
    lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trimEnd() + "\n"
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const markdown = render(parse(readFileSync(path.join(ROOT, SPEC), "utf8")));
  const target = path.join(ROOT, OUTPUT);
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(target, "utf8");
    } catch {
      // missing file: stale
    }
    if (current !== markdown) {
      console.error(`::error::${OUTPUT} is stale: run 'pnpm run docs:api' and commit it.`);
      process.exit(1);
    }
    console.log(`✔ ${OUTPUT} is up to date`);
  } else {
    writeFileSync(target, markdown);
    console.log(`wrote ${OUTPUT}`);
  }
}
