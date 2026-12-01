import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { handleCommand } from "../src/commands.ts";
import { Orchestrator } from "../src/orchestrator.ts";
import { Store } from "../src/store.ts";
import type { Memory } from "../src/memory.ts";
import type { Thread, UiEvent } from "../src/types.ts";

function setup() {
  const store = new Store(null);
  store.addProject({ id: "p", name: "프로젝트", instructions: "", coordinatorThreadId: "c", repoPath: "/repo", runnerId: "pc", createdAt: 1 });
  const thread: Thread = { id: "t", projectId: "p", kind: "worker", title: "작업", state: "idle", cwd: "/repo", codexThreadId: null, activeTurnId: null, worktree: null, checklist: "", createdAt: 1, updatedAt: 1 };
  store.addThread(thread);
  const orch = new Orchestrator({ store, hub: true, timers: false, memory: () => ({ index: () => "" }) as Memory });
  return { store, thread, orch };
}

function pc(completed = true) {
  const delivered: string[] = [];
  const codex = Object.assign(new EventEmitter(), {
    version: "test", listLoadedThreads: async () => [], readTurns: async () => [],
    readAccount: async () => ({ account: null, requiresOpenaiAuth: false }), readConfig: async () => ({ config: {} }), readRateLimits: async () => ({ rateLimits: null }), listModels: async () => [],
    startThread: async () => ({ threadId: "codex" }),
    startTurn: async (input: any) => { delivered.push(input.input[0].text); return { id: `turn-${delivered.length}`, status: completed ? "completed" : "inProgress" }; },
    steerTurn: async () => { assert.fail("user instructions must not steer a running turn"); },
  });
  const host = { sharedFolder: async () => ({ path: "/shared", files: [] }), threadFolder: async () => "/repo" };
  return { codex, delivered, link: { codex: codex as any, host: host as any, fresh: true } };
}
const settle = async (orch: Orchestrator) => { await Promise.all([...(orch as any).queues.values()]); };

test("reordered offline inputs deliver in the edited order and deleted input never runs", async () => {
  const { orch, thread } = setup();
  for (const text of ["첫째", "둘째", "셋째", "삭제할 지시"]) await orch.sendUserMessage(thread.id, text);
  const [one, two, three, gone] = thread.pendingInputs!;
  orch.updatePendingInput(thread.id, three!.id!, "up");
  orch.updatePendingInput(thread.id, three!.id!, "up");
  orch.updatePendingInput(thread.id, two!.id!, "edit", "고친 둘째");
  orch.updatePendingInput(thread.id, gone!.id!, "delete");
  assert.equal(orch.store.message(gone!.messageId!)!.cancelled, true);
  assert.deepEqual(thread.pendingInputs!.map((p) => p.id), [three!.id, one!.id, two!.id]);
  const runner = pc(); await orch.connectRunner("pc", runner.link); await settle(orch);
  assert.deepEqual(runner.delivered.map((t) => t.match(/\n([^\n]*)\n/)![1]), ["셋째", "첫째", "고친 둘째"]);
  assert.equal(thread.pendingInputs, undefined);
});

test("queued instructions start one per completed turn after reordering", async () => {
  const { orch, thread } = setup();
  const runner = pc(false); await orch.connectRunner("pc", runner.link);
  await orch.sendUserMessage(thread.id, "진행 중");
  await orch.sendUserMessage(thread.id, "나중"); await orch.sendUserMessage(thread.id, "먼저");
  orch.updatePendingInput(thread.id, thread.pendingInputs![1]!.id!, "up");
  assert.equal(runner.delivered.length, 1); assert.equal((orch as any).queues.size, 0);
  const complete = () => runner.codex.emit("notification", { method: "turn/completed", params: { threadId: thread.codexThreadId, turn: { id: thread.activeTurnId, status: "completed", items: [] } } });
  complete(); await settle(orch); assert.equal(runner.delivered.length, 2); assert.match(runner.delivered[1]!, /먼저/);
  complete(); await settle(orch); assert.equal(runner.delivered.length, 3); assert.match(runner.delivered[2]!, /나중/);
});

test("a stale queue command returns a clear error and refreshes the thread", async () => {
  const { orch, thread } = setup(); await orch.sendUserMessage(thread.id, "원본");
  const input = thread.pendingInputs![0]!;
  input.delivery = { kind: "start", afterTurnId: null, userMessageIds: [] };
  for (const action of ["edit", "delete", "up", "down"] as const) {
    const replies: UiEvent[] = [];
    await handleCommand(orch, { type: "updatePendingInput", threadId: thread.id, inputId: input.id!, action, text: "변경" }, (e) => replies.push(e));
    assert.equal(replies[0]!.type, "thread"); assert.ok(replies.some((e) => e.type === "error" && /이미 PC에 전달/.test(e.message)));
    assert.equal(input.userText, "원본");
  }
  const replies: UiEvent[] = [];
  await handleCommand(orch, { type: "updatePendingInput", threadId: thread.id, inputId: "gone", action: "delete" }, (e) => replies.push(e));
  assert.equal(replies[1]!.type, "error");
});

test("queue edits validate text and never cross an input being prepared for delivery", async () => {
  const { orch, thread, store } = setup();
  await orch.sendUserMessage(thread.id, "원본"); await orch.sendUserMessage(thread.id, "다음");
  const [first, second] = thread.pendingInputs!;
  for (const text of [" ", "x".repeat(20_001)]) assert.throws(() => orch.updatePendingInput(thread.id, first!.id!, "edit", text));
  thread.pendingInput = structuredClone(first!);
  assert.throws(() => orch.updatePendingInput(thread.id, first!.id!, "delete"), /이미 PC/);
  assert.throws(() => orch.updatePendingInput(thread.id, second!.id!, "up"), /전달 중/);
  delete thread.pendingInput;
  orch.updatePendingInput(thread.id, first!.id!, "edit", "새 내용");
  assert.equal(store.message(first!.messageId!)!.text, "새 내용");
  orch.updatePendingInput(thread.id, first!.id!, "delete"); orch.updatePendingInput(thread.id, second!.id!, "delete");
  assert.equal(thread.pendingInputs, undefined); assert.equal(thread.state, "idle");
});

test("pin order is stable and archiving preserves state while refusing running work", async () => {
  const { orch, thread, store } = setup();
  const other = { ...thread, id: "other" }; store.addThread(other);
  orch.pinThread(thread.id, true); const first = thread.pinnedAt;
  orch.pinThread(other.id, true); orch.pinThread(thread.id, true);
  assert.equal(thread.pinnedAt, first); assert.ok(other.pinnedAt! > first!);
  orch.setThreadState(thread.id, "review"); const since = thread.stateSince;
  orch.archiveThread(thread.id, true); assert.equal(thread.archived, true); assert.equal(thread.state, "review");
  orch.archiveThread(thread.id, false); assert.equal(thread.archived, undefined); assert.equal(thread.stateSince, since);
  orch.setThreadState(thread.id, "working"); assert.throws(() => orch.archiveThread(thread.id, true), /작업 중/);
  orch.pinThread(thread.id, false); assert.equal(thread.pinnedAt, undefined);
});

test("user messages and coordinator instructions reopen archived threads", async () => {
  const { orch, thread } = setup();
  orch.archiveThread(thread.id, true); await orch.sendUserMessage(thread.id, "다시 시작");
  assert.equal(thread.archived, undefined);
  delete thread.pendingInputs; thread.state = "idle";
  orch.archiveThread(thread.id, true); await (orch as any).deliver(thread, "코디네이터 지시");
  assert.equal(thread.archived, undefined);
});

test("saved prompt commands validate limits, scope, CRUD and complete permutations", async () => {
  const { orch, store } = setup();
  await handleCommand(orch, { type: "savePrompt", title: " 첫째 ", body: "본문", projectId: "p" }, () => {});
  const first = store.prompts[0]!;
  assert.equal(first.title, "첫째"); assert.equal(orch.snapshot().savedPrompts!.length, 1);
  orch.savePrompt({ title: "둘째", body: "전체" }); const second = store.prompts[1]!;
  orch.reorderPrompts([second.id, first.id]); assert.equal(store.prompts.find((p) => p.id === second.id)!.order, 0);
  assert.throws(() => orch.reorderPrompts([first.id, first.id]));
  assert.throws(() => orch.reorderPrompts([first.id]));
  for (const patch of [{ title: "" }, { title: "x".repeat(201) }, { body: " " }, { body: "x".repeat(20_001) }, { projectId: "missing" }, { id: "missing" }]) assert.throws(() => orch.savePrompt({ title: "제목", body: "내용", ...patch }));
  orch.savePrompt({ id: first.id, title: "수정", body: "x".repeat(20_000) });
  assert.equal(store.prompts.find((p) => p.id === first.id)!.body.length, 20_000);
  orch.deletePrompt(first.id); assert.equal(store.prompts.length, 1);
  for (let i = 1; i < 200; i++) orch.savePrompt({ title: `${i}`, body: "본문" });
  assert.throws(() => orch.savePrompt({ title: "초과", body: "본문" }), /200개/);
  orch.savePrompt({ id: second.id, title: "한도에서도 수정", body: "수정 가능" });
});

test("file history commands page file metadata without message bodies or unrelated threads", async () => {
  const { orch, store, thread } = setup();
  for (let n = 0; n < 80; n++) store.addMessage({ id: `m${n}`, threadId: thread.id, author: "user", text: "큰 대화 본문", ts: n, ...(n % 10 === 0 ? { outputs: [{ threadId: thread.id, path: `${n}.png` }] } : {}) });
  const replies: UiEvent[] = [];
  await handleCommand(orch, { type: "loadFileHistory", threadId: thread.id, limit: 3 }, (e) => replies.push(e));
  const result = replies[0]!; assert.equal(result.type, "fileHistory");
  if (result.type !== "fileHistory") return;
  assert.deepEqual(result.messages.map((m) => m.id), ["m50", "m60", "m70"]); assert.ok(result.hasMore); assert.ok(result.messages.every((m) => !m.text));
  assert.deepEqual(orch.fileHistory(thread.id, "m50", 3).messages.map((m) => m.id), ["m20", "m30", "m40"]);
});

test("state age changes only on transitions, and snapshot retains a reply hidden behind tool history", () => {
  const { orch, thread, store } = setup();
  orch.setThreadState(thread.id, "review"); const since = thread.stateSince;
  orch.renameThread(thread.id, "새 제목"); orch.pinThread(thread.id, true); assert.equal(thread.stateSince, since);
  store.addMessage({ id: "answer", threadId: thread.id, author: "agent", text: "마지막 답장", ts: 1 });
  for (let n = 0; n < 60; n++) store.addMessage({ id: `tool${n}`, threadId: thread.id, author: "agent", text: "", activity: { kind: "tool", summary: "tool", status: "completed" }, ts: n + 2 });
  assert.ok(orch.snapshot().messages.some((m) => m.id === "answer"));
});

test("legacy queued instructions keep their wrappers and attachment paths when edited", () => {
  const { orch, thread } = setup();
  thread.pendingInputs = [{ id: "legacy", text: '<message from="user">\n원본\n\n<attachments>\n- a.txt (text/plain, 1 bytes): /uploads/a.txt\n</attachments>\n</message>', images: [] }];
  orch.updatePendingInput(thread.id, "legacy", "edit", "수정");
  assert.match(thread.pendingInputs[0]!.text, /^<message from="user">\n수정\n\n<attachments>/);
  assert.ok(thread.pendingInputs[0]!.text.endsWith("/uploads/a.txt\n</attachments>\n</message>"));
});

test("new offline threads expose editable user text and the full attachment count", async () => {
  const { orch } = setup();
  const p = orch.store.project("p")!;
  orch.store.addThread({ ...orch.store.thread("t")!, id: "c", kind: "coordinator" });
  const worker = await orch.spawnFromUser(p.id, "첫 지시");
  const input = worker!.pendingInputs![0]!;
  orch.updatePendingInput(worker!.id, input.id!, "edit", "고친 지시");
  assert.equal(input.userText, "고친 지시"); assert.equal(input.attachmentCount, 0); assert.equal(orch.store.message(input.messageId!)!.text, "고친 지시");
});
