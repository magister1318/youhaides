import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../../../packages/core/src/types.ts";
import { buildItems } from "../src/conversationItems.ts";
import { selectLanguage } from "../src/i18n/index.ts";

const sys = (n: number, text: string, notice?: Message["notice"]): Message =>
  ({ id: `m${n}`, threadId: "t", author: "system", text, ts: Date.UTC(2026, 0, 1, 9, 0, n), ...(notice ? { notice } : {}) });
const texts = (ms: Message[]) => buildItems(ms, [], false).map(it => it.kind === "msg" ? it.m.text : it.kind);

test("repeated notices collapse by kind, not by wording", () => {
  selectLanguage("en");
  const shown = texts([sys(1, "Stopped (x).", "blocked"), sys(2, "Stopped (x).", "blocked"), sys(3, "Stopped (x).", "blocked")]);
  assert.equal(shown.length, 1);
  assert.match(shown[0]!, /^Stopped \(x\)\. ×3 · /);
  // Plain notices are never merged, whatever they say.
  assert.equal(texts([sys(1, "blocked"), sys(2, "blocked")]).length, 2);
  // Something in between starts a new group; the stored message is not changed.
  const first = sys(1, "Stopped.", "blocked");
  assert.equal(texts([first, sys(2, "Other."), sys(3, "Stopped.", "blocked"), sys(4, "Stopped.", "blocked")]).length, 3);
  assert.equal(first.text, "Stopped.");
});

test("the merged notice time follows the app language", () => {
  selectLanguage("ja");
  const ja = texts([sys(1, "A", "blocked"), sys(2, "A", "blocked")])[0]!;
  selectLanguage("en");
  const en = texts([sys(1, "A", "blocked"), sys(2, "A", "blocked")])[0]!;
  assert.notEqual(ja, en);
});
