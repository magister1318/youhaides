import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogs } from "../src/i18n/index.ts";

test("web translations have matching keys and interpolation variables", () => {
  const keys = Object.keys(catalogs.ko).sort() as Array<keyof typeof catalogs.ko>;
  const vars = (text: string) => [...text.matchAll(/\{([A-Za-z_]\w*)\}/g)].map((match) => match[1]).sort();
  for (const locale of ["en", "ja"] as const) {
    assert.deepEqual(Object.keys(catalogs[locale]).sort(), keys);
    for (const key of keys) assert.deepEqual(vars(catalogs[locale][key]), vars(catalogs.ko[key]), `${locale} ${key}`);
  }
});
