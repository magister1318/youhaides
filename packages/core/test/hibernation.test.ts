import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { CodexClient } from "../src/codex/client.ts";
import { thumbnailOf, type FileStore } from "../src/files.ts";
import type { Host } from "../src/host.ts";
import type { Memory } from "../src/memory.ts";
import { Orchestrator, WORKING_RECOVERY_MS } from "../src/orchestrator.ts";
import { Store, type Backend, type StoreData, type StoreChanges } from "../src/store.ts";
import type { Message, UiEvent } from "../src/types.ts";

/** Snapshots are copied so rebuilding cannot accidentally see the first instance's objects. */
class SavedBackend implements Backend {
  private data: StoreData = { projects: [], threads: [], decisions: [], messages: [] };
  load(): StoreData { return structuredClone(this.data); }
  save(changes: StoreChanges): void {
    for (const table of ["projects", "threads", "decisions", "messages"] as const) {
      const rows = new Map<string, any>(this.data[table].filter((r: any) => !changes.removed[table].includes(r.id) && (table !== "messages" || !changes.removedThreads.includes(r.threadId))).map((r) => [r.id, r]));
      for (const r of changes[table]) rows.set(r.id, r);
      (this.data[table] as any[]) = structuredClone([...rows.values()]);
    }
  }
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((r, fail) => { resolve = r; reject = fail; });
  return { promise, resolve, reject };
}

function pc() {
  const starts: any[] = [];
  const codex = Object.assign(new EventEmitter(), {
    version: "test",
    listLoadedThreads: async (): Promise<string[]> => [],
    readTurns: async (_threadId: string): Promise<any[]> => [],
    readAccount: async () => ({ account: null, requiresOpenaiAuth: false }),
    readConfig: async () => ({ config: {} }),
    readRateLimits: async () => ({ rateLimits: null }),
    listModels: async () => [],
    startThread: async () => ({ threadId: `codex-${crypto.randomUUID()}` }),
    startTurn: async (input: any) => { starts.push(input); return { id: `turn-${starts.length}`, status: "inProgress" }; },
    steerTurn: async (input: any) => { starts.push(input); },
  });
  const host = {
    resolvePath: async (path: string) => path,
    syncRepo: async () => "/repo",
    createWorktree: async () => ({ path: "/worktree", branch: "ade/test" }),
    threadFolder: async () => "/thread",
    sharedFolder: async () => ({ path: "/shared", files: [] }),
    review: async () => ({ files: [] }),
    saveUploads: async (projectId: string, uploads: Array<{ name: string; mime: string }>) => uploads.map((u) => ({ ...u, size: 1, path: `/uploads/${u.name}`, url: `/files/${projectId}/${u.name}` })),
    uploadPath: async () => null,
    writeUpload: async (_project: string, file: string, _offset: number, _data: string, last: boolean) => last ? `/uploads/${file}` : null,
  };
  return { starts, codex, host, link: () => ({ codex: codex as unknown as CodexClient, host: host as unknown as Host, fresh: true }) };
}

function orchestrator(store = new Store(null), files?: FileStore) {
  return new Orchestrator({ store, files, hub: true, timers: false, memory: () => ({ index: () => "" }) as Memory });
}

async function settled(orch: Orchestrator) {
  await Promise.all([...(orch as any).queues.values()]);
}

test("offline inputs survive a rebuilt store and start when their PC connects", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const runner = pc();
  await first.connectRunner("pc", runner.link());
  const project = await first.createProject({ name: "Offline", repoPath: "/repo", runnerId: "pc" });
  first.disconnectRunner("pc");
  await first.sendUserMessage(project.coordinatorThreadId, "첫 요청", [], "client-1");
  await first.sendUserMessage(project.coordinatorThreadId, "둘째 요청");
  const worker = (await first.spawnFromUser(project.id, "새 스레드도 기다립니다"))!;
  assert.equal(first.busy(), false, "no promise keeps the hub awake while waiting");
  assert.equal(first.nextDueAt(), null, "offline deliveries do not poll");
  first.store.flush();

  const second = orchestrator(new Store(backend));
  await second.sendUserMessage(project.coordinatorThreadId, "첫 요청", [], "client-1");
  assert.equal(second.store.messagesOf(project.coordinatorThreadId).filter((m) => m.clientId === "client-1").length, 1);
  await second.connectRunner("other-pc", pc().link());
  assert.equal(runner.starts.length, 0, "folder projects wait for their own PC");
  await second.connectRunner("pc", runner.link());
  await settled(second);
  const coordinator = second.store.thread(project.coordinatorThreadId)!;
  assert.equal(coordinator.pendingInputs?.length, 1, "the second input waits for the first turn");
  runner.codex.emit("notification", { method: "turn/completed", params: { threadId: coordinator.codexThreadId, turn: { id: coordinator.activeTurnId, status: "completed", items: [] } } });
  await settled(second);
  assert.equal(runner.starts.length, 3);
  assert.match(runner.starts[0].input[0].text, /첫 요청/);
  assert.match(runner.starts.find((s) => /둘째 요청/.test(s.input[0].text)).input[0].text, /둘째 요청/);
  assert.ok(second.store.thread(worker.id)!.activeTurnId);
  assert.ok(second.store.threads.every((t) => !t.pendingInputs?.length));
  second.store.flush();
});

test("cloud inputs wait for any PC across a restart", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const project = await first.createProject({ name: "Cloud" });
  await first.sendUserMessage(project.coordinatorThreadId, "클라우드 요청");
  assert.equal(first.busy(), false);
  first.store.flush();
  const second = orchestrator(new Store(backend));
  const runner = pc();
  await second.connectRunner("new-pc", runner.link());
  await settled(second);
  assert.match(runner.starts[0].input[0].text, /클라우드 요청/);
  second.store.flush();
});

test("busy covers slow repository, worktree and Codex thread preparation", async () => {
  for (const step of ["syncRepo", "createWorktree", "startThread"] as const) {
    const orch = orchestrator();
    const runner = pc();
    const started = deferred();
    const finish = deferred();
    const target = step === "startThread" ? runner.codex : runner.host;
    const original = (target as any)[step];
    (target as any)[step] = async (...args: any[]) => { started.resolve(); await finish.promise; return original(...args); };
    await orch.connectRunner("pc", runner.link());
    const project = await orch.createProject({ name: step, repoUrl: "https://example.com/repo.git" });
    const worker = (await orch.spawnFromUser(project.id, "준비 중"))!;
    await started.promise;
    assert.equal(worker.activeTurnId, null);
    assert.equal(orch.busy(), true, step);
    await orch.tick(Date.now() + WORKING_RECOVERY_MS + 1);
    assert.equal(worker.state, "working", "tracked preparation is never recovered as stuck");
    finish.resolve();
    await settled(orch);
    assert.ok(worker.activeTurnId);
  }
});

test("a PC lost during preparation leaves a sleeping delivery for reconnection", async () => {
  const orch = orchestrator();
  const runner = pc();
  const started = deferred();
  const lost = deferred();
  runner.host.syncRepo = async () => { started.resolve(); await lost.promise; return "/repo"; };
  await orch.connectRunner("pc", runner.link());
  const project = await orch.createProject({ name: "Disconnected", repoUrl: "https://example.com/repo.git" });
  const worker = (await orch.spawnFromUser(project.id, "연결되면 이어서"))!;
  await started.promise;
  orch.disconnectRunner("pc");
  lost.reject(new Error("runner disconnected"));
  await settled(orch);
  assert.equal(orch.busy(), false);
  assert.equal(worker.pendingInputs?.length, 1);
  runner.host.syncRepo = async () => "/repo";
  await orch.connectRunner("pc", runner.link());
  await settled(orch);
  assert.match(runner.starts[0].input[0].text, /연결되면 이어서/);
});

test("output and shared-file copies keep busy true after a turn ends", async () => {
  const copying = deferred();
  const finish = deferred();
  const keys: string[] = [];
  const files: FileStore = {
    put: async (key) => { keys.push(key); copying.resolve(); await finish.promise; },
    get: () => null, list: () => [], remove: () => {}, removeOne: () => {},
  };
  const orch = orchestrator(new Store(null), files);
  const runner = pc();
  await orch.connectRunner("pc", runner.link());
  const project = await orch.createProject({ name: "Copies" });
  const worker = (await orch.spawnFromUser(project.id, "파일을 만듭니다"))!;
  await settled(orch);
  (runner.host as any).review = async () => ({ files: [{ path: "output.txt", size: 1, mtime: 1 }] });
  (runner.host as any).readFile = async () => ({ mime: "text/plain", data: "YQ==" });
  (runner.host as any).sharedFolder = async () => ({ path: "/shared", files: [{ path: "shared.txt", size: 1, mtime: 1 }] });
  const idle = new Promise<void>((resolve) => orch.on("busy", () => { if (!orch.busy()) resolve(); }));
  runner.codex.emit("notification", { method: "turn/completed", params: { threadId: worker.codexThreadId, turn: { id: worker.activeTurnId, status: "completed" } } });
  await copying.promise;
  assert.equal(worker.activeTurnId, null);
  assert.equal(orch.busy(), true);
  finish.resolve();
  await idle;
  assert.ok(keys.some((key) => key.startsWith("t/")));
  assert.ok(keys.some((key) => key.startsWith("s/")));
});

test("tick fails an orphaned working thread, or redelivers its known input", async () => {
  const orch = orchestrator();
  const project = await orch.createProject({ name: "Recovery" });
  const thread = orch.store.thread(project.coordinatorThreadId)!;
  const events: UiEvent[] = [];
  orch.on("event", (e) => events.push(structuredClone(e)));
  orch.setThreadState(thread.id, "working");
  const at = thread.updatedAt;
  assert.equal(orch.nextDueAt(at), at + WORKING_RECOVERY_MS);
  await orch.tick(at + WORKING_RECOVERY_MS - 1);
  assert.equal(thread.state, "working");
  await orch.tick(at + WORKING_RECOVERY_MS);
  assert.equal(thread.state, "failed");
  assert.ok(events.some((e) => e.type === "thread" && e.thread.state === "failed"));
  assert.ok(orch.store.messagesOf(thread.id).some((m) => m.text.includes("메시지를 다시 보내 주세요")));

  thread.pendingInput = { text: "복구할 요청", images: [] };
  orch.setThreadState(thread.id, "working");
  await orch.tick(thread.updatedAt + WORKING_RECOVERY_MS);
  assert.equal(orch.busy(), false, "recovery can wait for a PC, too");
  const runner = pc();
  await orch.connectRunner("pc", runner.link());
  await settled(orch);
  assert.match(runner.starts[0].input[0].text, /복구할 요청/);
});

test("a message is broadcast only after all of its hub file copies resolve", async () => {
  const copying = deferred();
  const finish = deferred();
  const files: FileStore = {
    put: async () => { copying.resolve(); await finish.promise; },
    get: () => null, list: () => [], remove: () => {}, removeOne: () => {},
  };
  const orch = orchestrator(new Store(null), files);
  const runner = pc();
  await orch.connectRunner("pc", runner.link());
  const project = await orch.createProject({ name: "Attachments" });
  const events: UiEvent[] = [];
  orch.on("event", (e) => events.push(e));
  const send = orch.sendUserMessage(project.coordinatorThreadId, "이미지를 보세요", [{ name: "image.png", mime: "image/png", data: "YQ==" }]);
  await copying.promise;
  assert.equal(orch.busy(), true);
  assert.ok(!events.some((e) => e.type === "message" && e.message.attachments?.length));
  finish.resolve();
  await send;
  assert.ok(events.some((e) => e.type === "message" && e.message.attachments?.length));
});

test("malformed or oversized thumbnails are ignored, and a failed thumbnail write still sends the original", async () => {
  for (const value of [null, {}, { mime: "image/png", data: "YQ==" }, { mime: "image/webp", data: "!" }, { mime: "image/jpeg", data: "" }, { mime: "image/webp", data: Buffer.alloc(60_000).toString("base64") }]) {
    assert.equal(thumbnailOf(value), undefined);
  }
  const files: FileStore = {
    put: (key) => { if (key.startsWith("thumb/")) throw new Error("thumbnail storage failed"); },
    get: () => null, list: () => [], remove: () => {}, removeOne: () => {},
  };
  const orch = orchestrator(new Store(null), files);
  const runner = pc();
  await orch.connectRunner("pc", runner.link());
  const project = await orch.createProject({ name: "Optional thumbnail" });
  await orch.sendUserMessage(project.coordinatorThreadId, "original still sends", [{ name: "photo.png", mime: "image/png", data: "YQ==", thumb: { mime: "image/webp", data: "Yg==" } }]);
  const attachment = orch.store.messagesOf(project.coordinatorThreadId).find((m) => m.attachments)?.attachments![0];
  assert.ok(attachment?.url);
  assert.equal(attachment.thumb, undefined);
});

test("a restart between PC acceptance and the start answer delivers the input once", async () => {
  for (const status of ["inProgress", "completed"] as const) {
    const backend = new SavedBackend();
    const first = orchestrator(new Store(backend));
    const runner = pc();
    const accepted = deferred();
    const lostAnswer = deferred();
    const turns: any[] = [];
    runner.codex.readTurns = async () => structuredClone(turns);
    runner.codex.listLoadedThreads = async () => first.store.threads.flatMap((t) => t.codexThreadId ? [t.codexThreadId] : []);
    (runner.codex as any).threadStatus = async () => status === "inProgress" ? "active" : "idle";
    runner.codex.startTurn = async (input: any) => {
      runner.starts.push(input);
      turns.push({ id: "accepted-turn", status, items: [{ id: "user-1", type: "userMessage" }] });
      accepted.resolve();
      await lostAnswer.promise;
      return turns[0];
    };
    await first.connectRunner("pc", runner.link());
    const project = await first.createProject({ name: "Deploy", repoPath: "/repo", runnerId: "pc" });
    void first.sendUserMessage(project.coordinatorThreadId, "Deliver exactly once");
    await accepted.promise;
    const saved = new Store(backend);
    assert.equal(saved.thread(project.coordinatorThreadId)!.activeTurnId, null, "the hub has no turn answer or notification yet");
    assert.equal(saved.thread(project.coordinatorThreadId)!.pendingInputs?.length, 1);

    first.disconnectRunner("pc");
    const second = orchestrator(saved);
    await second.connectRunner("pc", { ...runner.link(), fresh: false });
    await settled(second);
    const thread = second.store.thread(project.coordinatorThreadId)!;
    assert.equal(runner.starts.length, 1, status);
    assert.equal(thread.pendingInputs, undefined);
    assert.equal(thread.activeTurnId, status === "inProgress" ? "accepted-turn" : null);
    assert.equal(thread.state, status === "inProgress" ? "working" : "idle");
    second.store.flush();
  }
});

test("reconciliation consumes an accepted head and still delivers the next queued input", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const runner = pc();
  await first.connectRunner("pc", runner.link());
  const project = await first.createProject({ name: "Queue", repoPath: "/repo", runnerId: "pc" });
  const thread = first.store.thread(project.coordinatorThreadId)!;
  Object.assign(thread, {
    codexThreadId: "codex", activeTurnId: "started-turn", state: "working",
    pendingInputs: [
      { text: "already accepted", images: [], delivery: { kind: "start", afterTurnId: "older-turn", userMessageIds: [] } },
      { text: "next input", images: [] },
    ],
  });
  first.store.flush();
  first.disconnectRunner("pc");
  runner.codex.listLoadedThreads = async () => ["codex"];
  runner.codex.readTurns = async () => [{ id: "older-turn", status: "completed" }, { id: "started-turn", status: "inProgress" }];
  (runner.codex as any).threadStatus = async () => "active";
  const second = orchestrator(new Store(backend));
  await second.connectRunner("pc", { ...runner.link(), fresh: false });
  await settled(second);
  assert.equal(runner.starts.length, 1);
  assert.match(runner.starts[0].input[0].text, /next input/);
  assert.equal(second.store.thread(thread.id)!.pendingInputs, undefined);
  second.store.flush();
});

test("an accepted steer with a lost answer is not steered twice on reconnect", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const runner = pc();
  await first.connectRunner("pc", runner.link());
  const project = await first.createProject({ name: "Steer", repoPath: "/repo", runnerId: "pc" });
  await first.sendUserMessage(project.coordinatorThreadId, "start");
  const thread = first.store.thread(project.coordinatorThreadId)!;
  const items = [{ id: "first-user", type: "userMessage" }];
  runner.codex.listLoadedThreads = async () => [thread.codexThreadId!];
  runner.codex.readTurns = async () => [{ id: thread.activeTurnId, status: "inProgress", items: structuredClone(items) }];
  (runner.codex as any).threadStatus = async () => "active";
  const accepted = deferred();
  runner.codex.steerTurn = async (input: any) => {
    runner.starts.push(input);
    items.push({ id: "steered-user", type: "userMessage" });
    accepted.resolve();
    await deferred().promise;
  };
  // Coordinator/system instructions still steer; user instructions now wait for completion.
  void (first as any).deliver(thread, "steer once");
  await accepted.promise;
  first.disconnectRunner("pc");
  const second = orchestrator(new Store(backend));
  await second.connectRunner("pc", { ...runner.link(), fresh: false });
  await settled(second);
  assert.equal(runner.starts.length, 2, "one start and one steer");
  assert.equal(second.store.thread(thread.id)!.pendingInputs, undefined);
  second.store.flush();
});

test("stopped and archived orphaned inputs are never recovered after a restart", async () => {
  for (const action of ["stop", "archive"] as const) {
    const backend = new SavedBackend();
    const first = orchestrator(new Store(backend));
    const project = await first.createProject({ name: action });
    const thread = (await first.spawnFromUser(project.id, "do not redeliver"))!;
    delete thread.pendingInputs;
    thread.pendingInput = { text: "do not redeliver", images: [] };
    if (action === "stop") await first.interrupt(thread.id);
    else { first.setThreadState(thread.id, "idle"); first.archiveThread(thread.id, true); }
    first.store.flush();
    const second = orchestrator(new Store(backend));
    await second.tick(thread.updatedAt + WORKING_RECOVERY_MS);
    const runner = pc();
    await second.connectRunner("pc", runner.link());
    await settled(second);
    assert.equal(runner.starts.length, 0, action);
    if (action === "stop") assert.equal(second.store.thread(thread.id)!.pendingInput, undefined);
    second.store.flush();
  }
});

test("a stored input is recovered at most once, including across another restart", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const project = await first.createProject({ name: "Recover once" });
  const thread = first.store.thread(project.coordinatorThreadId)!;
  thread.pendingInput = { text: "recover this", images: [] };
  first.setThreadState(thread.id, "working");
  await first.tick(thread.updatedAt + WORKING_RECOVERY_MS);
  assert.equal(thread.pendingInputs?.[0]?.recovered, true);
  first.store.flush();
  const second = orchestrator(new Store(backend));
  const runner = pc();
  await second.connectRunner("pc", runner.link());
  await settled(second);
  const recovered = second.store.thread(thread.id)!;
  assert.equal(runner.starts.length, 1);
  assert.equal(recovered.pendingInput?.recovered, true);
  recovered.activeTurnId = null; // The recovered turn is orphaned a second time.
  second.store.touch();
  second.store.flush();
  second.disconnectRunner("pc");
  const third = orchestrator(new Store(backend));
  await third.tick(recovered.updatedAt + WORKING_RECOVERY_MS);
  assert.equal(third.store.thread(thread.id)!.state, "failed");
  assert.ok(third.store.messagesOf(thread.id).some((m) => m.text === "작업 준비가 다시 중단되어 작업을 실패로 표시했습니다. 메시지를 다시 보내 주세요."));
  await third.connectRunner("pc", runner.link());
  await settled(third);
  assert.equal(runner.starts.length, 1);
  third.store.flush();
});

test("offline decision choices and written answers survive sleeps before and after the answer", async () => {
  for (const choice of [true, false]) {
    const backend = new SavedBackend();
    const first = orchestrator(new Store(backend));
    const project = await first.createProject({ name: "Offline decision" });
    first.store.addDecision({ id: "decision", threadId: project.coordinatorThreadId, question: "Which option?", options: ["First", "Second"], recommended: 0, chosen: null, createdAt: Date.now() });
    first.store.flush();
    const second = orchestrator(new Store(backend));
    if (choice) await second.chooseDecision("decision", 1);
    else await second.answerDecision("decision", "My answer");
    assert.equal(second.busy(), false);
    assert.equal(second.nextDueAt(), null);
    const third = orchestrator(new Store(backend));
    const runner = pc();
    await third.connectRunner("pc", runner.link());
    await settled(third);
    assert.equal(runner.starts.length, 1);
    assert.match(runner.starts[0].input[0].text, choice ? /chosen="Second"/ : /answer="My answer"/);
    third.store.flush();
  }
});

test("a previously unknown active turn consumes a legacy pending head on reconnect", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const project = await first.createProject({ name: "Unknown turn" });
  const thread = first.store.thread(project.coordinatorThreadId)!;
  Object.assign(thread, { runnerId: "pc", codexThreadId: "codex", state: "working", pendingInputs: [{ text: "already delivered", images: [] }] });
  first.store.flush();
  const runner = pc();
  runner.codex.listLoadedThreads = async () => ["codex"];
  runner.codex.readTurns = async () => [{ id: "unknown-turn", status: "inProgress" }];
  (runner.codex as any).threadStatus = async () => "active";
  const second = orchestrator(new Store(backend));
  await second.connectRunner("pc", { ...runner.link(), fresh: false });
  await settled(second);
  assert.equal(runner.starts.length, 0);
  assert.equal(second.store.thread(thread.id)!.pendingInputs, undefined);
  assert.equal(second.store.thread(thread.id)!.activeTurnId, "unknown-turn");
  second.store.flush();
});

test("unavailable turn history preserves an uncertain input until reconnect can reconcile it", async () => {
  const backend = new SavedBackend();
  const first = orchestrator(new Store(backend));
  const project = await first.createProject({ name: "Read failure" });
  const thread = first.store.thread(project.coordinatorThreadId)!;
  Object.assign(thread, { runnerId: "pc", codexThreadId: "codex", state: "working", pendingInputs: [{ text: "uncertain", images: [], delivery: { kind: "start", afterTurnId: null, userMessageIds: [] } }] });
  first.store.flush();
  const runner = pc();
  runner.codex.listLoadedThreads = async () => ["codex"];
  runner.codex.readTurns = async () => { throw new Error("history unavailable"); };
  const second = orchestrator(new Store(backend));
  await second.connectRunner("pc", { ...runner.link(), fresh: false });
  await settled(second);
  assert.ok(second.store.thread(thread.id)!.pendingInputs?.[0]?.delivery);
  assert.equal(runner.starts.length, 0);
  second.disconnectRunner("pc");
  runner.codex.readTurns = async () => [{ id: "accepted-turn", status: "completed" }];
  await second.connectRunner("pc", { ...runner.link(), fresh: false });
  await settled(second);
  assert.equal(second.store.thread(thread.id)!.pendingInputs, undefined);
  assert.equal(runner.starts.length, 0);
  second.store.flush();
});

test("stopping during preparation prevents delivery when the preparation finishes", async () => {
  const orch = orchestrator();
  const runner = pc();
  const preparing = deferred();
  const finish = deferred();
  runner.codex.startThread = async () => { preparing.resolve(); await finish.promise; return { threadId: "codex" }; };
  await orch.connectRunner("pc", runner.link());
  const project = await orch.createProject({ name: "Stop preparation" });
  const thread = (await orch.spawnFromUser(project.id, "stop this"))!;
  await preparing.promise;
  await orch.interrupt(thread.id);
  finish.resolve();
  await settled(orch);
  await orch.tick(thread.updatedAt + WORKING_RECOVERY_MS);
  assert.equal(thread.state, "idle");
  assert.equal(thread.pendingInput, undefined);
  assert.equal(thread.pendingInputs, undefined);
  assert.equal(runner.starts.length, 0);
});
