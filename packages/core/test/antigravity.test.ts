import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalAcpEngine } from "../src/acp/local.ts";
import { acpApprovalAnswer } from "../src/acp/approvals.ts";
import { createLocalOrchestrator } from "../src/local.ts";
import { nativePlanToChecklist, planStepsToChecklist } from "../src/orchestrator/notifications.ts";

async function setup(t: TestContext, ...args: string[]) {
  const agy = new LocalAcpEngine([process.execPath, fileURLToPath(new URL("mock-antigravity.mjs", import.meta.url)), ...args]);
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-acp-"));
  const { orch, host } = await createLocalOrchestrator(null, { agy, dataDir, timers: false, ephemeral: true });
  t.after(() => agy.close());
  orch.enableLocalHost(host, "Local");
  const project = await orch.createProject({ name: "Demo", engine: "agy" });
  const messages = (id: string) => orch.store.messagesOf(id).map(m => m.text);
  const wait = (condition: () => unknown) => new Promise<void>((resolve, reject) => {
    const done = () => { orch.off("event", changed); clearTimeout(timer); };
    const timer = setTimeout(() => { done(); reject(new Error(JSON.stringify(orch.store.threads.map(t => messages(t.id))))); }, 10000);
    const check = () => { if (condition()) { done(); resolve(); } };
    const changed = () => queueMicrotask(check);
    orch.on("event", changed);
    check();
  });
  return { orch, project, messages, wait };
}

test("LocalAcpEngine coordinator delegates over local MCP with no Codex process", async t => {
  const { orch, project, messages, wait } = await setup(t);
  assert.equal((await orch.createProject({ name: "Default" })).engine ?? "codex", "codex");
  await orch.sendUserMessage(project.coordinatorThreadId, "delegate");
  await wait(() => orch.store.threadsOf(project.id).some(t => t.kind === "worker" && t.state === "idle"));
  const worker = orch.store.threadsOf(project.id).find(t => t.kind === "worker")!;
  assert.match(worker.codexThreadId!, /^agy:/);
  assert.equal(worker.checklist, "✱ Review");
  assert.ok(messages(worker.id).includes("OK youhaness_worker"));
  assert.ok(!messages(worker.id).includes("hidden"));
  await orch.sendUserMessage(worker.id, "manual");
  await wait(() => worker.state === "idle");
  assert.match(worker.checklist, /Manual/);
});

test("ACP approvals respect decline and one-time acceptance", async t => {
  const { orch, project, messages, wait } = await setup(t);
  const worker = (await orch.spawnFromUser(project.id, "permission"))!;
  for (const decision of ["decline", "accept"] as const) {
    if (decision === "accept") await orch.sendUserMessage(worker.id, "permission");
    await wait(() => orch.snapshot().approvals.length);
    const card = orch.snapshot().approvals[0]!;
    assert.equal(card.summary, "echo demo");
    orch.resolveApproval(card.id, decision);
    await wait(() => worker.state === "idle");
    assert.ok(messages(worker.id).includes(decision === "accept" ? "answer yes" : "answer no"));
  }
  assert.equal(acpApprovalAnswer({ options: [{ kind: "allow_always", optionId: "persist" }] }, "accept").outcome.outcome, "cancelled");
});

test("steer, stop and restore after a disconnected CLI without replay", async t => {
  const { orch, project, messages, wait } = await setup(t);
  const worker = (await orch.spawnFromUser(project.id, "wait here"))!;
  await wait(() => messages(worker.id).includes("started"));
  await orch.sendUserMessage(worker.id, "continue", [], undefined, true);
  await wait(() => worker.state === "idle");
  const session = worker.codexThreadId;
  await orch.sendUserMessage(worker.id, "wait here");
  await wait(() => messages(worker.id).filter(m => m === "started").length === 2);
  await orch.interrupt(worker.id);
  await wait(() => !worker.activeTurnId);
  await orch.sendUserMessage(worker.id, "disconnect");
  await wait(() => worker.state === "failed");
  assert.ok(!worker.pendingInputs?.length);
  await orch.sendUserMessage(worker.id, "continue");
  await wait(() => worker.state === "idle");
  assert.equal(worker.codexThreadId, session);
  assert.equal(messages(worker.id).filter(m => m === "OK youhaness_worker").length, 2);
});

test("both engine plans become standard checklist entries", () => {
  assert.equal(planStepsToChecklist([{ step: "one", status: "completed" }, { step: "two", status: "inProgress" }]), "✓ one\n✱ two");
  assert.equal(nativePlanToChecklist("- [x] one\n- [ ] two"), "✓ one\n○ two");
});

test("signed-out CLI returns an actionable error and never switches providers", async t => {
  const { orch, project, messages } = await setup(t, "--signed-out");
  await orch.sendUserMessage(project.coordinatorThreadId, "hello");
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  assert.equal(coord.state, "failed");
  assert.equal(coord.codexThreadId, null);
  assert.equal(project.engine, "agy");
  assert.match(messages(coord.id).join(" "), /agy login/);
  assert.ok(!coord.pendingInputs?.length);
});
