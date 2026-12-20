import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_WAIT_MS, ClaudeCli } from "../src/acp/claude.ts";
import { checklistLimits } from "../src/acp/checklistNudge.ts";
import { LocalAcpEngine } from "../src/acp/local.ts";
import { createLocalOrchestrator } from "../src/local.ts";
import type { Thread } from "../src/types.ts";

const command = [process.execPath, fileURLToPath(new URL("mock-claude.mjs", import.meta.url))];
const worker = [{ name: "youhaness_worker", command: "unused", args: [], env: [] }];

/** Talks to ClaudeCli directly, as the engine does, and records what it reports. */
async function direct(t: import("node:test").TestContext, waitMs?: number) {
  const cli = new ClaudeCli(command, waitMs);
  const client = cli.connect();
  t.after(() => client.close());
  const updates: any[] = [];
  client.on("notification", ({ method, params }: any) => { if (method === "session/update") updates.push(params.update); });
  const { sessionId } = await client.request("session/new", { cwd: tmpdir(), mcpServers: worker });
  const prompt = (text: string) => client.request<any>("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
  const shown = () => updates.filter(u => u.sessionUpdate === "agent_message_chunk").map(u => u.content.text).join("");
  return { client, sessionId, prompt, shown, updates };
}

test("checklist hook: one answer per callback, with the reminder once it is due", async t => {
  const saved = { ...checklistLimits };
  t.after(() => Object.assign(checklistLimits, saved));
  const first = await direct(t);
  // Not due: the callback is answered, without a reminder.
  assert.equal((await first.prompt("hook")).stopReason, "end_turn");
  assert.equal(first.shown(), "hooks 1 nudged 0 -");
  const { shown, prompt: again } = await direct(t);
  Object.assign(checklistLimits, { ms: 0, tools: 1 });
  assert.equal((await again("hook")).stopReason, "end_turn");
  assert.match(shown(), /^hooks 1 nudged 1 PostToolUse$/);
});

test("checklist hook: a rejected initialize keeps the session and only drops the reminder", async t => {
  const saved = { ...checklistLimits };
  t.after(() => Object.assign(checklistLimits, saved));
  Object.assign(checklistLimits, { ms: 0, tools: 1 });
  const { prompt, shown } = await direct(t);
  assert.equal((await prompt("hook rejectinit")).stopReason, "end_turn");
  assert.equal(shown(), "hooks 1 nudged 0 -");
});

test("streamed text shows once per content block, also with whitespace differences", async t => {
  const { prompt, shown } = await direct(t);
  assert.equal((await prompt("blocks")).stopReason, "end_turn");
  assert.equal(shown(), "Alpha one. Beta two. Gamma three. Delta four.");
});

test("a steer queued behind a stopped run is not sent again", async t => {
  const { client, sessionId, prompt, shown } = await direct(t);
  const first = prompt("hold");
  while (!shown().includes("waiting")) await new Promise(r => setTimeout(r, 10));
  client.notify("session/cancel", { sessionId });
  const steer = await prompt("steer after stop");
  assert.equal(steer.stopReason, "cancelled");
  assert.equal((await first).stopReason, "cancelled");
  assert.ok(!shown().includes("youhaness_worker"), "the steer started no new run");
  // A new prompt after the stop runs normally.
  assert.equal((await prompt("next")).stopReason, "end_turn");
});

test("a background command never keeps the turn open; its later run is a new turn", async t => {
  assert.equal(BACKGROUND_WAIT_MS, 30_000);
  const claude = new LocalAcpEngine(undefined, new ClaudeCli(command, 300));
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-claude-bg-"));
  const { orch, host } = await createLocalOrchestrator(null, { claude, dataDir, timers: false, ephemeral: true });
  t.after(() => claude.close());
  orch.enableLocalHost(host, "Local");
  const project = await orch.createProject({ name: "Example", engine: "claude" });
  const texts = (id: string) => orch.store.messagesOf(id).filter(m => m.author !== "system" && m.author !== "user").map(m => m.text);
  const wait = (condition: () => unknown, ms = 15000) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { clearInterval(poll); reject(new Error("timed out")); }, ms);
    const poll = setInterval(() => { if (condition()) { clearInterval(poll); clearTimeout(timer); resolve(); } }, 20);
  });
  const finished: string[] = [];
  orch.on("workerTurnFinished", (th: Thread) => finished.push(th.id));
  const turns = new Map<string, Set<string>>();
  orch.on("event", (e: any) => {
    if (e.type === "thread" && e.thread.activeTurnId)
      (turns.get(e.thread.id) ?? turns.set(e.thread.id, new Set()).get(e.thread.id)!).add(e.thread.activeTurnId);
  });

  // A command that never ends (a dev server): the turn ends after the wait.
  const server = (await orch.spawnFromUser(project.id, "background"))!;
  const started = Date.now();
  await wait(() => texts(server.id).includes("started in background"));
  await wait(() => !server.activeTurnId && server.state !== "working");
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(finished, [server.id]);
  // The process kept running; the next message joins it as a new turn.
  await orch.sendUserMessage(server.id, "hello again");
  await wait(() => texts(server.id).includes("youhaness_worker high new") && !server.activeTurnId);
  assert.deepEqual(finished, [server.id, server.id]);

  // A command that ends after the turn did: Claude's own follow-up run is a new turn.
  const short = (await orch.spawnFromUser(project.id, "background 1200"))!;
  await wait(() => texts(short.id).includes("started in background") && !short.activeTurnId);
  assert.equal(finished.filter(id => id === short.id).length, 1);
  await wait(() => texts(short.id).includes("background finished") && !short.activeTurnId);
  assert.equal(turns.get(short.id)?.size, 2, "the follow-up had its own turn");
  assert.equal(finished.filter(id => id === short.id).length, 2);
  assert.notEqual(short.state, "working");
});
