import { test } from "node:test";
import assert from "node:assert/strict";
import { onNotification } from "../src/orchestrator/notifications.ts";
import type { TurnOutputs } from "../src/orchestrator/context.ts";

/** Just enough orchestrator for turn notifications of one worker thread. */
function fixture() {
  const thread: any = { id: "thr_1", kind: "worker", codexThreadId: "cx_1", state: "idle", activeTurnId: null, updatedAt: 0 };
  const turnOutputs = new Map<string, TurnOutputs>();
  const attached: string[][] = [];
  const noop = () => {};
  const ctx: any = {
    runners: new Map([["r1", {}]]),
    store: { threadByCodexId: () => thread, messagesOf: () => [] },
    turnOutputs, finishedTurns: new Set(), turnActivity: new Map(), guardedTurns: new Set(),
    undelegated: new Set(), closingThreads: new Set(),
    activityOf: noop, touchThread: noop, emit: noop, addMessage: noop, updateMessage: noop,
    setState: (t: any, s: string) => { t.state = s; },
    track: (p: Promise<unknown>) => p,
    attachTurnOutputs: async (t: any) => {
      attached.push([...(turnOutputs.get(t.id)?.files ?? [])]);
      turnOutputs.delete(t.id);
    },
  };
  const send = (method: string, id: string, status = "completed") =>
    onNotification(ctx, "r1", { method, params: { threadId: "cx_1", turn: { id, status } } });
  return { thread, turnOutputs, attached, send };
}

test("files of a stopped turn never land on the next turn's reply", () => {
  const { thread, turnOutputs, attached, send } = fixture();
  send("turn/started", "t1");
  turnOutputs.get(thread.id)!.files.add("old.png");
  thread.pendingFiles = { since: turnOutputs.get(thread.id)!.since, paths: ["old.png"] };
  // The person stops t1 and starts t2 before t1 reports completion.
  send("turn/started", "t2");
  assert.deepEqual([...turnOutputs.get(thread.id)!.files], []);
  assert.equal(thread.pendingFiles, undefined);
  send("turn/completed", "t1", "interrupted");
  assert.equal(turnOutputs.get(thread.id)?.turnId, "t2");
  turnOutputs.get(thread.id)!.files.add("new.png");
  send("turn/completed", "t2");
  assert.deepEqual(attached, [["new.png"]]);
});

test("a turn that completes after losing focus drops its files", () => {
  const { thread, turnOutputs, attached, send } = fixture();
  send("turn/started", "t1");
  turnOutputs.get(thread.id)!.files.add("old.png");
  thread.activeTurnId = null; // no longer current, e.g. stopped
  send("turn/completed", "t1", "interrupted");
  assert.equal(turnOutputs.has(thread.id), false);
  send("turn/started", "t2");
  send("turn/completed", "t2");
  assert.deepEqual(attached, [[]]);
});

test("the same turn starting again keeps its files", () => {
  const { thread, turnOutputs, send } = fixture();
  send("turn/started", "t1");
  turnOutputs.get(thread.id)!.files.add("a.png");
  send("turn/started", "t1");
  assert.deepEqual([...turnOutputs.get(thread.id)!.files], ["a.png"]);
});
