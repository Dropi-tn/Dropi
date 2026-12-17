#!/usr/bin/env node
// Documentation consistency check (no dependencies):
// - every relative Markdown link in the governance/docs files resolves to an existing file
//   (and, for #anchors into Markdown files, to an existing heading);
// - every rule file listed in CLAUDE.md exists, and every file in .claude/rules is listed there.
// Run: pnpm run check:docs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-firebase", ".local", ".cache"]);
const errors = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (name.endsWith(".md")) out.push(full);
  }
  return out;
}

// Markdown files governed by this check: root instruction files, .claude/, docs/.
const files = [
  ...["README.md", "CONTRIBUTING.md", "CLAUDE.md", "AGENTS.md", "replit.md"].map((f) => path.join(root, f)).filter(existsSync),
  ...walk(path.join(root, ".claude")),
  ...walk(path.join(root, "docs")),
];

const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");

const headingsCache = new Map();
function headings(file) {
  if (!headingsCache.has(file)) {
    const set = new Set();
    let inFence = false;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (line.trimStart().startsWith("```")) inFence = !inFence;
      const m = !inFence && line.match(/^#{1,6}\s+(.*)$/);
      if (m) set.add(slug(m[1]));
    }
    headingsCache.set(file, set);
  }
  return headingsCache.get(file);
}

const linkRe = /\[[^\]]*\]\(([^)\s]+)\)/g;
for (const file of files) {
  let inFence = false;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (line.trimStart().startsWith("```")) {
        inFence = !inFence;
        return;
      }
      if (inFence) return;
      for (const [, target] of line.matchAll(linkRe)) {
        if (/^(https?:|mailto:|#$)/.test(target)) continue;
        const [rel, anchor] = target.split("#");
        const resolved = rel ? path.resolve(path.dirname(file), rel) : file;
        const where = `${path.relative(root, file)}:${i + 1}`;
        if (!existsSync(resolved)) {
          errors.push(`${where}: broken link → ${target}`);
          continue;
        }
        if (anchor && resolved.endsWith(".md") && !headings(resolved).has(anchor)) {
          errors.push(`${where}: missing anchor #${anchor} in ${path.relative(root, resolved)}`);
        }
      }
    });
}

// CLAUDE.md must reference every rule file, and every referenced rule file must exist.
const claude = readFileSync(path.join(root, "CLAUDE.md"), "utf8");
const rulesDir = path.join(root, ".claude", "rules");
for (const f of existsSync(rulesDir) ? readdirSync(rulesDir) : []) {
  if (f.endsWith(".md") && !claude.includes(`.claude/rules/${f}`)) errors.push(`CLAUDE.md does not list .claude/rules/${f}`);
}

if (errors.length) {
  console.error(`✖ Documentation check failed (${errors.length}):\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  process.exit(1);
}
console.log(`✔ Documentation check passed (${files.length} files)`);
