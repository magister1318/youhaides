import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCli } from "../src/acp/claude.ts";
import { LocalAcpEngine } from "../src/acp/local.ts";
import { handleCommand } from "../src/commands.ts";
import { claudeChoice, claudeModel, ENGINE_IDS, ENGINES, modelName } from "../src/engines.ts";
import { createLocalOrchestrator } from "../src/local.ts";

test("every engine fills in the whole table", () => {
  for (const id of ENGINE_IDS) {
    const e = ENGINES[id];
    assert.ok(e.name);
    for (const kind of ["coordinator", "worker"] as const) {
      const d = e.defaults[kind];
      if (e.models.length) {
        const model = e.models.find((m) => m.id === d.model);
        assert.ok(model && model.efforts.includes(d.effort!), `${id} ${kind}`);
      }
    }
    assert.ok(!e.models.length || e.models.filter((m) => m.isDefault).length === 1);
  }
});

test("Claude model names as people write them; anything else never reaches the command line", () => {
  for (const name of ["Opus 5.6", "opus", "claude-opus-5-6", "OPUS-5.6"]) assert.equal(claudeModel(name), "claude-opus-5-6", name);
  assert.equal(claudeModel("Sonnet"), "sonnet");
  assert.equal(claudeModel("Opus 5.5"), "claude-opus-5-5");
  for (const name of ["", null, undefined, "gpt-6", "--dangerously-skip-permissions", "opus; rm", "best"]) assert.equal(claudeModel(name), undefined, String(name));
  assert.deepEqual(claudeChoice("coordinator"), { model: "sonnet", effort: "low" });
  assert.deepEqual(claudeChoice("worker"), { model: "sonnet", effort: "high" });
  assert.deepEqual(claudeChoice("worker", { model: null, effort: "max" }, { model: "opus", effort: "low" }), { model: "claude-opus-5-6", effort: "max" });
  assert.deepEqual(claudeChoice("worker", { model: "gpt-6", effort: "wild" }), { model: "sonnet", effort: "high" });
  assert.equal(modelName("claude-opus-5-6"), "Opus 5.6");
  assert.equal(modelName("claude-sonnet-5-6"), "Sonnet 5.6");
});

async function setup(t: TestContext, waitMs?: number) {
  const command = [process.execPath, fileURLToPath(new URL("mock-claude.mjs", import.meta.url))];
  const claude = new LocalAcpEngine(undefined, new ClaudeCli(command, waitMs));
  const { orch, host } = await createLocalOrchestrator(null, { claude, dataDir: mkdtempSync(join(tmpdir(), "youhaness-engines-")), timers: false, ephemeral: true });
  t.after(() => claude.close());
  orch.enableLocalHost(host, "Local");
  const project = await orch.createProject({ name: "Example", engine: "claude" });
  const texts = (id: string) => orch.store.messagesOf(id).map((m) => m.text);
  const wait = (condition: () => unknown) => new Promise<void>((resolve, reject) => {
    const done = () => { orch.off("event", changed); clearTimeout(timer); };
    const timer = setTimeout(() => { done(); reject(new Error("timed out")); }, 15000);
    const check = () => { if (condition()) { done(); resolve(); } };
    const changed = () => queueMicrotask(check);
    orch.on("event", changed);
    check();
  });
  const command_ = (cmd: Parameters<typeof handleCommand>[1]) => handleCommand(orch, cmd, () => {});
  return { orch, project, texts, wait, run: command_ };
}

test("Claude starts as before, follows the project's and the thread's choice, and has a stand-in model", async (t) => {
  const { orch, project, texts, wait, run } = await setup(t);
  const worker = (await orch.spawnFromUser(project.id, "which model"))!;
  await wait(() => texts(worker.id).includes("model sonnet high fallback none") && !worker.activeTurnId);
  orch.updateProject(project.id, { defaults: { thread: { model: "claude-opus-5-6", effort: null } } });
  await orch.sendUserMessage(worker.id, "which model");
  await wait(() => texts(worker.id).includes("model claude-opus-5-6 high fallback sonnet") && !worker.activeTurnId);
  await run({ type: "setThreadModel", threadId: worker.id, model: "claude-haiku-5-5", effort: "max" });
  await orch.sendUserMessage(worker.id, "which model");
  await wait(() => texts(worker.id).includes("model claude-haiku-5-5 max fallback sonnet") && !worker.activeTurnId);
  // The project chat keeps its own default.
  await orch.sendUserMessage(project.coordinatorThreadId, "which model");
  await wait(() => texts(project.coordinatorThreadId).includes("model sonnet low fallback none"));
});

test("a model that cannot be used is told once, and the work goes on", async (t) => {
  const { orch, project, texts, wait } = await setup(t);
  orch.updateProject(project.id, { defaults: { thread: { model: "claude-opus-5-6", effort: null } } });
  const worker = (await orch.spawnFromUser(project.id, "which model unavailable"))!;
  await wait(() => texts(worker.id).some((x) => x.startsWith("model ")) && !worker.activeTurnId);
  await orch.sendUserMessage(worker.id, "which model unavailable again");
  await wait(() => texts(worker.id).filter((x) => x.startsWith("model ")).length === 2 && !worker.activeTurnId);
  assert.notEqual(worker.state, "failed");
  assert.equal(texts(worker.id).filter((x) => x.includes("Opus 5.6") && x.includes("Sonnet 5.6")).length, 1);
});

test("a process kept for a background command takes the newly picked model", async (t) => {
  const { orch, project, texts, wait } = await setup(t, 100);
  const worker = (await orch.spawnFromUser(project.id, "background"))!;
  await wait(() => texts(worker.id).includes("started in background") && !worker.activeTurnId);
  orch.setThreadModel(worker.id, "claude-opus-5-6", null);
  await orch.sendUserMessage(worker.id, "which model");
  await wait(() => texts(worker.id).some((x) => x.startsWith("model claude-opus-5-6")));
});

test("a failed thread keeps the reason and sends its instruction again on request", async (t) => {
  const { orch, project, texts, wait, run } = await setup(t);
  const worker = (await orch.spawnFromUser(project.id, "break"))!;
  await wait(() => worker.state === "failed");
  assert.ok(worker.failure?.reason);
  assert.equal(texts(worker.id).at(-1), worker.failure!.reason);
  assert.equal(worker.failure!.input?.userText, "break");
  const asked = () => orch.store.messagesOf(worker.id).filter((m) => m.author === "user").length;
  assert.equal(asked(), 1);
  await run({ type: "retryThread", threadId: worker.id });
  await wait(() => texts(worker.id).includes("finished after retry") && !worker.activeTurnId);
  assert.equal(asked(), 1, "the person's message is not repeated");
  assert.equal(worker.failure, undefined);
  // Nothing to try again now: no new turn starts.
  const before = texts(worker.id).length;
  await run({ type: "retryThread", threadId: worker.id });
  assert.equal(texts(worker.id).length, before);
});
