// Sends the first message of a new project through ADE's orchestrator to a real `codex app-server`
// and checks Codex accepted a turn (no ChatGPT login needed: the turn itself fails later, offline).
// Usage: npx tsx e2e/send-real.ts /path/to/codex
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAppServer } from "../packages/core/src/codex/appServer.ts";
import { createLocalOrchestrator } from "../packages/core/src/local.ts";

const bin = process.argv[2] ?? "codex";
const dataDir = mkdtempSync(join(tmpdir(), "ade-send-"));
mkdirSync(join(dataDir, "codex-home"));
const codex = new CodexAppServer({ command: [bin, "app-server"], env: { ...process.env, CODEX_HOME: join(dataDir, "codex-home"), RUST_LOG: "off" } });
await codex.start();
console.log("codex", codex.version);
const { orch } = await createLocalOrchestrator(codex, { dataDir, ephemeral: true, timers: false });
const project = await orch.createProject({ name: "Real" });
await orch.sendUserMessage(project.coordinatorThreadId, "안녕");
const deadline = Date.now() + 15_000;
let thread = orch.store.thread(project.coordinatorThreadId)!;
while (Date.now() < deadline && !thread.activeTurnId && !orch.store.messagesOf(thread.id).some((m) => m.author === "system")) {
  await new Promise((r) => setTimeout(r, 100));
}
const system = orch.store.messagesOf(thread.id).filter((m) => m.author === "system").map((m) => m.text);
const ok = !!thread.codexThreadId && (!!thread.activeTurnId || thread.state === "working") && !system.some((t) => t.includes("list_turns"));
console.log(ok ? "ok  " : "FAIL", "first message started a Codex turn", JSON.stringify({ codexThread: thread.codexThreadId, turn: thread.activeTurnId, state: thread.state, system }));
codex.stop();
process.exit(ok ? 0 : 1);
