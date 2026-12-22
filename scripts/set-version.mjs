// node scripts/set-version.mjs 1.7.0   writes the version everywhere it is kept
// node scripts/set-version.mjs --check  fails when the places disagree
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const V = "\\d+\\.\\d+\\.\\d+";
/** Each file with the text around the version; only the first match in a file is this release. */
const places = [
  ["package.json", '("version": ")' + V],
  ["packages/core/package.json", '("version": ")' + V],
  ["apps/web/package.json", '("version": ")' + V],
  ["apps/desktop/package.json", '("version": ")' + V],
  ["apps/desktop/src-tauri/tauri.conf.json", '("version": ")' + V],
  ["apps/desktop/src-tauri/Cargo.toml", '(^version = ")' + V],
  ["apps/desktop/src-tauri/Cargo.lock", '(name = "youhaness[^"]*"\\r?\\nversion = ")' + V],
  ["packages/core/src/version.ts", '(VERSION = ")' + V],
  ["package-lock.json", '("name": "youhaness",\\s+"version": ")' + V],
  ["package-lock.json", '("": \\{\\s+"name": "youhaness",\\s+"version": ")' + V],
  ["package-lock.json", '("apps/desktop": \\{\\s+"name": "[^"]+",\\s+"version": ")' + V],
  ["package-lock.json", '("apps/web": \\{\\s+"name": "[^"]+",\\s+"version": ")' + V],
  ["package-lock.json", '("packages/core": \\{\\s+"name": "[^"]+",\\s+"version": ")' + V],
];
const arg = process.argv[2];
const found = [];
for (const [file, pattern] of places) {
  const path = join(root, file);
  const text = readFileSync(path, "utf8");
  const m = new RegExp(pattern, "m").exec(text);
  if (!m) { console.error(`No version found in ${file}`); process.exit(1); }
  if (arg === "--check") found.push([file, m[0].slice(m[1].length)]);
  else if (new RegExp("^" + V + "$").test(arg ?? "")) writeFileSync(path, text.slice(0, m.index) + m[1] + arg + text.slice(m.index + m[0].length));
  else { console.error("Give a version such as 1.7.0, or --check"); process.exit(1); }
}
if (arg === "--check") {
  const versions = new Set(found.map(([, v]) => v));
  if (versions.size > 1) { console.error("The version is not the same everywhere:\n" + found.map(([f, v]) => `  ${v}  ${f}`).join("\n")); process.exit(1); }
  console.log(`Version ${[...versions][0]} everywhere`);
}
