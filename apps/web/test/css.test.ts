import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkCss, parseCss, classesOf } from "../scripts/check-css.mjs";

test("stylesheets: no unused classes, no selector defined in two stylesheets, no stray !important", () => {
  assert.deepEqual(checkCss(), []);
});

test("the CSS check sees nested media rules, grouped selectors and classes inside :has()", () => {
  const rules = parseCss("x.css", "@media (max-width: 9px) { .a, .b > .c:has(.d) { color: red } }\n@keyframes k { from { opacity: 0 } }");
  assert.equal(rules.length, 1);
  assert.deepEqual(rules[0].selectors, [".a", ".b > .c:has(.d)"]);
  assert.equal(rules[0].context, "@media (max-width: 9px)");
  assert.deepEqual(classesOf('.b > .c:has(.d)[data-x=".e"]'), ["b", "c", "d"]);
});

test("the CSS check reports an unused class, a selector in two stylesheets, a conflict and !important", () => {
  const dir = mkdtempSync(join(tmpdir(), "css-check-"));
  try {
    mkdirSync(join(dir, "styles"));
    writeFileSync(join(dir, "styles", "index.css"), "@import './a.css';\n@import './b.css';\n");
    writeFileSync(join(dir, "styles", "a.css"), ".used { color: red; }\n.used { color: blue; }\n.gone { color: red; }\n");
    writeFileSync(join(dir, "styles", "b.css"), ".used { margin: 0 !important; }\n");
    writeFileSync(join(dir, "App.tsx"), 'export const App = () => <div className="used" />;\n');
    const problems: string[] = checkCss(dir);
    assert.equal(problems.length, 4, problems.join("\n"));
    assert.match(problems.join("\n"), /unused class \.gone/);
    assert.match(problems.join("\n"), /sets color to blue/);
    assert.match(problems.join("\n"), /also defined in styles\/a\.css:1/);
    assert.match(problems.join("\n"), /!important in "\.used"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
