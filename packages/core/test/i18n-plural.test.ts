import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMessage } from "../src/i18n.ts";

test("English messages pick singular or plural words by count", () => {
  const text = "{count} {count:item needs|items need} attention";
  assert.equal(formatMessage(text, { count: 1 }, "en"), "1 item needs attention");
  assert.equal(formatMessage(text, { count: 3 }, "en"), "3 items need attention");
  assert.equal(formatMessage(text, { count: 0 }, "en"), "0 items need attention");
  assert.equal(formatMessage(text, {}, "en"), "{count} {count:item needs|items need} attention");
  assert.equal(formatMessage("{n}개", { n: 1 }, "ko"), "1개");
});
