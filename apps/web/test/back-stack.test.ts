import assert from "node:assert/strict";
import { test } from "node:test";
import { BACK_KEY, createBackStack } from "../src/backStack.ts";

function fixture() {
  const queue: Array<() => void> = [];
  const entries: Array<Record<string, unknown>> = [{ other: "keep" }];
  let index = 0;
  const history = {
    get state() { return entries[index]!; },
    pushState(state: Record<string, unknown>) { entries.splice(++index); entries.push(state); },
    replaceState(state: Record<string, unknown>) { entries[index] = state; },
    go(delta: number) { queue.push(() => { index += delta; stack.pop(); }); },
  };
  const stack = createBackStack(history, (run) => queue.push(run));
  const flush = () => { for (let count = 0; queue.length; count++) { assert.ok(count < 100, "history must settle"); queue.shift()!(); } };
  const back = () => { index--; assert.ok(index >= 0); stack.pop(); flush(); };
  return { stack, history, entries, flush, back, index: () => index };
}

test("browser back closes only the topmost sheet and retains unrelated history state", () => {
  const f = fixture();
  const closed: string[] = [];
  f.stack.add("list", () => closed.push("list")); f.flush();
  f.stack.add("thread", () => closed.push("thread")); f.flush();
  f.stack.add("viewer", () => closed.push("viewer")); f.flush();
  f.back(); assert.deepEqual(closed, ["viewer"]);
  f.back(); assert.deepEqual(closed, ["viewer", "thread"]);
  assert.deepEqual(f.history.state[BACK_KEY], ["list"]);
  assert.equal(f.history.state.other, "keep");
});

test("button closes consume their entries so the next back closes the underlying sheet", () => {
  const f = fixture();
  const closed: string[] = [];
  f.stack.add("menu", () => closed.push("menu")); f.flush();
  const closeDialog = f.stack.add("dialog", () => closed.push("dialog")); f.flush();
  closeDialog(); f.flush();
  assert.equal(f.index(), 1);
  assert.deepEqual(closed, []);
  f.back(); assert.deepEqual(closed, ["menu"]);
});

test("rapid dialog replacement waits for its back navigation before pushing a new entry", () => {
  const f = fixture();
  const close = f.stack.add("settings", () => assert.fail("button close already handled")); f.flush();
  close();
  f.stack.add("diagnostics", () => {});
  f.flush();
  assert.equal(f.index(), 1);
  assert.deepEqual(f.history.state[BACK_KEY], ["diagnostics"]);
  f.back(); assert.equal(f.index(), 0);
});

test("StrictMode setup/cleanup/setup coalesces into one entry", () => {
  const f = fixture();
  f.stack.add("dialog", () => {})();
  f.stack.add("dialog", () => {});
  f.flush();
  assert.equal(f.index(), 1);
  assert.equal(f.entries.length, 2);
});

test("removing a lower pane and its nested dialog returns directly to the base", () => {
  const f = fixture();
  const a = f.stack.add("thread", () => {}); f.flush();
  const b = f.stack.add("confirm", () => {}); f.flush();
  a(); b(); f.flush();
  assert.equal(f.index(), 0);
});

test("discard/cancel preserves the editor above its viewer through repeated Back attempts", () => {
  const f = fixture();
  let questions = 0, confirming = false, viewerClosed = false;
  f.stack.add("viewer", () => { viewerClosed = true; }); f.flush();
  const leaveEditor = f.stack.add("editor", () => {
    if (!confirming) { confirming = true; questions++; }
    return false;
  }); f.flush();
  for (let attempt = 1; attempt <= 5; attempt++) {
    f.back();
    assert.equal(questions, attempt); assert.equal(viewerClosed, false);
    assert.deepEqual(f.history.state[BACK_KEY], ["viewer", "editor"]);
    const cancel = f.stack.add("confirm", () => { confirming = false; }); f.flush();
    // Cancel by browser Back, then dismiss the React registration.
    f.back(); cancel(); f.flush();
    assert.equal(confirming, false);
    assert.equal(f.index(), 2, "the editor keeps a real entry instead of consuming its viewer's entry");
  }
  leaveEditor(); f.flush();
  assert.deepEqual(f.history.state[BACK_KEY], ["viewer"]);
  f.back(); assert.equal(viewerClosed, true);
});
