import assert from "node:assert/strict";
import { test } from "node:test";
import { forwardDesktopEvents } from "../src/desktop-events.ts";
import { Orchestrator } from "../src/orchestrator.ts";
import { Store } from "../src/store.ts";
import type { DesktopNotice, Thread, UiEvent } from "../src/types.ts";

const worker = (id: string, state: Thread["state"], extra: Partial<Thread> = {}): Thread => ({
  id, state, projectId: "p1", kind: "worker", title: "Sensitive title", codexThreadId: null,
  activeTurnId: null, cwd: "", worktree: null, checklist: "", createdAt: 1, updatedAt: 1, ...extra,
});

test("native notifications filter by event, focused thread and preferences without copying content", () => {
  const orch = new Orchestrator({
    store: new Store(null), timers: false,
    memory: () => ({ list: () => [], read: () => null, write() {}, delete() {}, index: () => "" }),
  });
  const delivered: DesktopNotice[] = [];
  forwardDesktopEvents(orch, (line) => {
    if (line.startsWith("@@youhaness-notification ")) delivered.push(JSON.parse(line.slice("@@youhaness-notification ".length)));
  });
  const emit = (event: unknown) => orch.emit("event", event as UiEvent);
  const a = { id: "a1", threadId: "c1", summary: "Sensitive approval" };
  const d = { id: "d1", threadId: "t1", question: "Sensitive question", chosen: null };
  emit({ type: "approval", approval: a });
  emit({ type: "approval", approval: a });
  const view = {};
  orch.emit("noticeFocus", view, "t1");
  emit({ type: "decision", decision: d });
  emit({ type: "thread", thread: worker("t2", "failed") });
  orch.emit("noticeFocus", view, null);
  emit({ type: "decision", decision: { ...d, id: "d2" } });
  orch.setNotifications("failed", false);
  emit({ type: "thread", thread: worker("t3", "failed") });
  const done = worker("t4", "done");
  emit({ type: "thread", thread: done });
  orch.emit("workerTurnFinished", done);
  orch.emit("workerTurnFinished", worker("t5", "idle", { routineRun: { routineId: "r1", revision: 1, scheduledAt: 0, requestedAt: 0, manual: false, skipped: 0 } }));
  orch.emit("testNotification");
  assert.deepEqual(delivered.map(({ kind, thread }) => [kind, thread]), [
    ["approval", "c1"], ["failed", "t2"], ["decision", "t1"], ["done", "t4"], ["done", "t5"], ["test", ""],
  ]);
  assert.notEqual(delivered[3]!.title, delivered[4]!.title);
  assert.ok(delivered.every((notice) => notice.body.length <= 120 && !JSON.stringify(notice).includes("Sensitive")));
});
