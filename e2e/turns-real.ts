// Checks CodexClient.readTurns against a real `codex app-server` (no ChatGPT login needed).
// Usage: npx tsx e2e/turns-real.ts /path/to/codex
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAppServer } from "../packages/core/src/codex/appServer.ts";
import { toolsFor } from "../packages/core/src/tools.ts";

const bin = process.argv[2] ?? "codex";
const home = mkdtempSync(join(tmpdir(), "ade-turns-"));
const codex = new CodexAppServer({ command: [bin, "app-server"], env: { ...process.env, CODEX_HOME: home, RUST_LOG: "off" } });
await codex.start();
let failed = false;
const check = (label: string, ok: boolean, detail: unknown) => { console.log(ok ? "ok  " : "FAIL", label, JSON.stringify(detail)); if (!ok) failed = true; };
console.log("codex", codex.version);
const { threadId } = await codex.startThread({ cwd: home, sandbox: "workspace-write", approvalPolicy: "on-request", approvalsReviewer: "user", developerInstructions: "x", serviceName: "ade", dynamicTools: toolsFor("worker") } as any);
const fresh = await codex.readTurns(threadId, null, 1);
check("fresh thread has no turns", fresh.length === 0, fresh.length);
const t1 = await codex.startTurn({ threadId, input: [{ type: "text", text: "one", text_elements: [] }] } as any);
// Codex writes the history a moment after turn/start answers.
const started = Date.now();
let after = await codex.readTurns(threadId, null, 1);
while (!after.length && Date.now() - started < 5000) after = await codex.readTurns(threadId, null, 1);
check("first turn listed", after.at(-1)?.id === t1.id, { ids: after.map((t) => t.id), ms: Date.now() - started });
await codex.steerTurn({ threadId, input: [{ type: "text", text: "two", text_elements: [] }], expectedTurnId: t1.id } as any);
await new Promise((r) => setTimeout(r, 1500));
const steered = await codex.readTurns(threadId, t1.id);
const users = steered.find((t) => t.id === t1.id)?.items?.filter((i) => i.type === "userMessage").length ?? 0;
check("steer shows as a second user message in the turn", users === 2, users);
check("status reads", ["active", "idle"].includes(await codex.threadStatus(threadId)), null);
codex.stop();
process.exit(failed ? 1 : 0);
