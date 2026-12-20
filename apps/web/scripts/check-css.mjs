#!/usr/bin/env node
// Static checks for the web app's stylesheets (no dependencies):
//  1. every class in a selector appears somewhere in src/**/*.{ts,tsx}, unless it is in DYNAMIC below;
//  2. a selector is defined in one stylesheet per media context (no override layers), and within that
//     stylesheet does not give one property two different values;
//  3. !important only where IMPORTANT allows it.
// Run: node scripts/check-css.mjs   (exits 1 and lists the problems)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../src/", import.meta.url));

/** Classes put together at run time, so their full names never appear in the source. */
export const DYNAMIC = new Set([
  // scheduleView.ts: badge tone built as `tone-${tone}`.
  "tone-brand", "tone-ok", "tone-run", "tone-warn", "tone-danger", "tone-neutral",
  // Activity.tsx: `act-${kind}` on the activity line and its motion.
  "act-thinking", "act-command", "act-fileChange", "act-webSearch", "act-tool", "act-subagent", "act-waiting", "act-writing",
  // theme / state classes built as `${state}` or `count ${kind}` from thread and runner states.
  "working", "waiting", "running", "blocked", "failed", "review", "done", "idle", "fresh",
  // main.tsx toggles html.hidden while the window is hidden.
  "hidden",
]);

/** Class prefixes added by libraries: highlight.js marks code tokens hljs-*, and titles "title function_" / "title class_". */
export const DYNAMIC_PATTERN = /^(hljs-.+|function_|class_)$/;

/** Selectors (exact text) whose rules may use !important, and why. */
export const IMPORTANT = new Map([
  // Reduced motion must beat every component animation, whatever its specificity.
  ["*", "prefers-reduced-motion"],
  ["*::before", "prefers-reduced-motion"],
  ["*::after", "prefers-reduced-motion"],
  // A hidden window pauses every animation.
  ["html.hidden *", "hidden window"],
  ["html.hidden *::before", "hidden window"],
  ["html.hidden *::after", "hidden window"],
  // The indeterminate bar overrides the inline width the determinate bar sets from progress.
  [".load-bar > span.indeterminate", "inline style"],
  [".download-bar > span.indeterminate", "inline style"],
]);

export function walk(dir, ext, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, ext, out);
    else if (ext.test(name)) out.push(path);
  }
  return out;
}

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));

/** Flat list of style rules: { file, line, context, selectors, body }. Keyframes are skipped. */
export function parseCss(file, text) {
  const css = stripComments(text), rules = [];
  const lineOf = (i) => css.slice(0, i).split("\n").length;
  function block(start, end, context) {
    let i = start;
    while (i < end) {
      const open = css.indexOf("{", i);
      if (open < 0 || open >= end) break;
      const semi = css.indexOf(";", i);
      if (semi >= 0 && semi < open && css.slice(i, semi).trim().startsWith("@")) { i = semi + 1; continue; }
      let depth = 1, j = open + 1;
      while (j < end && depth) { if (css[j] === "{") depth++; else if (css[j] === "}") depth--; j++; }
      const head = css.slice(i, open).trim().replace(/\s+/g, " ");
      if (head.startsWith("@")) {
        if (/^@(media|supports|container|layer)\b/.test(head)) block(open + 1, j - 1, [...context, head]);
      } else {
        const selectors = splitList(head).map((s) => s.trim().replace(/\s*([>+~])\s*/g, " $1 ").replace(/\s+/g, " "));
        rules.push({ file, line: lineOf(open), context: context.join(" | "), selectors, body: css.slice(open + 1, j - 1) });
      }
      i = j;
    }
  }
  block(0, css.length, []);
  return rules;
}

function splitList(s) {
  const out = []; let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

export const classesOf = (selector) =>
  [...selector.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"|'[^']*'/g, "").matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);

export function sourceWords(dir = root) {
  const words = new Set();
  for (const file of walk(dir, /\.tsx?$/)) {
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
    for (const m of text.matchAll(/[A-Za-z_][\w-]*/g)) words.add(m[0]);
  }
  return words;
}

/** Stylesheets in cascade order: styles/index.css's imports first, then the rest (phone.css). */
export function stylesheets(dir = root) {
  const index = join(dir, "styles", "index.css");
  const ordered = [...readFileSync(index, "utf8").matchAll(/@import\s+['"]([^'"]+)['"]/g)].map((m) => join(dir, "styles", m[1]));
  const rest = walk(dir, /\.css$/).filter((f) => !ordered.includes(f) && f !== index && !/[\\/]styles\.css$/.test(f));
  return [...ordered, ...rest];
}

export function checkCss(dir = root) {
  const files = stylesheets(dir);
  const rules = files.flatMap((f) => parseCss(relative(dir, f).replace(/\\/g, "/"), readFileSync(f, "utf8")));
  const words = sourceWords(dir), problems = [];
  const seen = new Map(), props = new Map();
  const declsOf = (body) => body.split(";").filter((d) => d.includes(":")).map((d) => [d.slice(0, d.indexOf(":")).trim().toLowerCase(), d.slice(d.indexOf(":") + 1).trim().replace(/\s+/g, " ")]);
  for (const r of rules) {
    const where = `${r.file}:${r.line}`;
    for (const sel of r.selectors) {
      for (const cls of classesOf(sel)) if (!words.has(cls) && !DYNAMIC.has(cls) && !DYNAMIC_PATTERN.test(cls)) problems.push(`${where} unused class .${cls} in "${sel}"`);
      const key = `${r.context} ${sel}`;
      const first = seen.get(key);
      if (!first) seen.set(key, { file: r.file, where });
      else if (first.file !== r.file) problems.push(`${where} "${sel}"${r.context ? ` in ${r.context}` : ""} is also defined in ${first.where}`);
      for (const [prop, value] of declsOf(r.body)) {
        const before = props.get(`${key} ${prop}`);
        if (before && before.value !== value) problems.push(`${where} "${sel}" sets ${prop} to ${value}, but ${before.where} set ${before.value}`);
        if (!before) props.set(`${key} ${prop}`, { where, value });
      }
      if (/!important/.test(r.body) && !IMPORTANT.has(sel)) problems.push(`${where} !important in "${sel}"`);
    }
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const problems = checkCss();
  for (const p of problems) console.log(p);
  if (problems.length) { console.log(`${problems.length} CSS problems`); process.exitCode = 1; }
}
