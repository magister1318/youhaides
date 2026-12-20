import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));

/** Every .ts/.tsx source outside the dictionaries, with comments removed. */
function sources(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { if (name !== "i18n") walk(path); continue; }
      if (!/\.tsx?$/.test(name)) continue;
      const text = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
      out.push([relative(src, path).replace(/\\/g, "/"), text]);
    }
  };
  walk(src);
  return out;
}

test("UI text goes through the dictionaries, not an inline tr(ko, en, ja) helper", () => {
  const offenders = sources().filter(([, text]) => /(^|[^\w.$])tr\s*\(\s*["'`]/m.test(text) || /from\s+["']\.\.?\/labels(\.ts)?["']/.test(text)).map(([file]) => file);
  assert.deepEqual(offenders, []);
});

test("no Korean string literal outside the dictionaries", () => {
  const hangul = /[가-힣]/;
  const offenders: string[] = [];
  for (const [file, text] of sources()) {
    for (const match of text.matchAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|(?<![=\-])>[^<>{}]*</g)) {
      if (hangul.test(match[0])) offenders.push(`${file}: ${match[0].slice(0, 60)}`);
    }
  }
  assert.deepEqual(offenders, []);
});
