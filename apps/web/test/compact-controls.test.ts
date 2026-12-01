import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueuedInputs } from "../src/QueuedInputs.tsx";
import { PromptPicker } from "../src/SavedPrompts.tsx";
import type { Thread } from "../../../packages/core/src/types.ts";

const thread: Thread = { id: "t", projectId: "p", kind: "worker", title: "Thread", state: "working", codexThreadId: null, activeTurnId: "run", cwd: "", worktree: null, checklist: "", createdAt: 1, updatedAt: 1,
  pendingInputs: [{ id: "a", text: "First instruction", images: [] }, { id: "b", text: "Second instruction", images: ["one", "two"], attachmentCount: 3, delivery: { kind: "steer", afterTurnId: "run", userMessageIds: [] } }] };

function withViewport(narrow: boolean, render: () => string): string {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: () => ({ matches: narrow }) } });
  try { return render(); }
  finally {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  }
}
const queue = (narrow: boolean, online = true) => withViewport(narrow, () => renderToStaticMarkup(createElement(QueuedInputs, { thread, online, send() {} })));

test("phone queues start collapsed with a count and retain the offline delivery explanation", () => {
  const html = queue(true);
  assert.match(html, /대기 중 2건 · 작업이 끝나면 보냅니다/);
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /class="queued-list" hidden=""/);
  assert.match(queue(true, false), /PC가 켜지면 보냅니다/);
  assert.match(queue(false), /aria-expanded="true"/);
  assert.doesNotMatch(queue(false), /hidden=""/);
});

test("queued rows omit zero attachments, use real attachment counts and keep delivery actions locked", () => {
  const html = queue(true);
  assert.doesNotMatch(html, /첨부 0개/);
  assert.match(html, /aria-label="첨부 3개"/);
  for (const action of ["수정", "삭제", "위로", "아래로"]) {
    assert.match(html, new RegExp(`aria-label="1번째 대기 지시 ${action}"`));
    assert.match(html, new RegExp(`aria-label="2번째 대기 지시 ${action}" disabled=""`));
  }
  assert.match(html, /aria-label="전달 중"/);
});

test("phone prompt choices render beside the composer and only include available project prompts", () => {
  const html = withViewport(true, () => renderToStaticMarkup(createElement(PromptPicker, {
    open: true, onOpenChange() {}, onPick() {}, projectId: "p",
    prompts: [{ id: "a", title: "Global prompt", body: "Global" }, { id: "b", title: "Project prompt", body: "Local", projectId: "p" }, { id: "c", title: "Other prompt", body: "Other", projectId: "q" }],
  })));
  assert.match(html, /class="prompt-picker prompt-popover"/);
  assert.match(html, /aria-modal="false"/);
  assert.match(html, /Global prompt/); assert.match(html, /Project prompt/);
  assert.doesNotMatch(html, /Other prompt/);
  assert.match(html, /href="#saved-prompts"/);
});
