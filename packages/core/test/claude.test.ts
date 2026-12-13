import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCli, claudeUsage } from "../src/acp/claude.ts";
import { LocalAcpEngine } from "../src/acp/local.ts";
import { createLocalOrchestrator } from "../src/local.ts";

test("Claude usage rejects stale, missing and malformed windows", () => {
  assert.equal(claudeUsage({ rateLimitType: "five_hour", utilization: 1.2 }), null);
  assert.equal(claudeUsage({ rateLimitType: "five_hour", utilization: .1, resetsAt: 1 }), null);
  assert.equal(claudeUsage({}), null);
  assert.equal(claudeUsage({ rateLimitType: "seven_day", utilization: 0 })?.secondary?.usedPercent, 0);
});

test("Claude uses isolated roles, forwards decisions, resumes, stops and reports its own limits", async t => {
  const command = [process.execPath, fileURLToPath(new URL("mock-claude.mjs", import.meta.url))];
  const claude = new LocalAcpEngine(undefined, new ClaudeCli(command));
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-claude-test-"));
  const { orch, host } = await createLocalOrchestrator(null, { claude, dataDir, timers: false, ephemeral: true });
  t.after(() => claude.close());
  orch.enableLocalHost(host, "Local");
  const project = await orch.createProject({ name: "Example", engine: "claude" });
  const messages = (id: string) => orch.store.messagesOf(id).map(m => m.text);
  const wait = (condition: () => unknown) => new Promise<void>((resolve, reject) => {
    const done = () => { orch.off("event", changed); clearTimeout(timer); };
    const timer = setTimeout(() => { done(); reject(new Error("Claude fixture timed out")); }, 15000);
    const check = () => { if (condition()) { done(); resolve(); } };
    const changed = () => queueMicrotask(check);
    orch.on("event", changed);
    check();
  });
  await orch.sendUserMessage(project.coordinatorThreadId, "hello");
  await wait(() => messages(project.coordinatorThreadId).includes("youhaness_coordinator low new"));
  const worker = (await orch.spawnFromUser(project.id, "approve"))!;
  await wait(() => orch.snapshot().approvals.length);
  const card = orch.snapshot().approvals[0]!;
  assert.equal(card.summary, "echo example");
  orch.resolveApproval(card.id, "decline");
  await wait(() => messages(worker.id).includes("deny") && !worker.activeTurnId);
  assert.match(worker.codexThreadId!, /^claude:/);
  await orch.sendUserMessage(worker.id, "continue");
  await wait(() => messages(worker.id).includes("youhaness_worker high resume") && !worker.activeTurnId);
  const runner = orch.snapshot().runners[0]!;
  assert.equal(runner.claudeUsage?.primary?.usedPercent, 31);
  assert.equal(runner.claudeUsage?.secondary?.usedPercent, 52);
  assert.ok(!runner.account.usage);
  await orch.sendUserMessage(worker.id, "hold");
  await wait(() => messages(worker.id).includes("waiting"));
  await orch.interrupt(worker.id);
  await wait(() => !worker.activeTurnId);
  assert.equal(worker.state, "idle");
});
