import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const result = (id, result) => send({ id, result });
const update = (sessionId, update) => send({ method: "session/update", params: { sessionId, update } });
const text = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const sessions = new Map();
const waiting = new Map();

// Launch the actual stdio transport supplied by the app and call a role-specific tool.
async function tool(server, name, args) {
  const env = Object.fromEntries(server.env.map(x => [x.name, x.value]));
  const child = spawn(server.command, server.args, { env: { ...process.env, ...env }, windowsHide: true });
  const output = createInterface({ input: child.stdout });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n");
  for await (const line of output) {
    child.stdin.end();
    const response = JSON.parse(line);
    if (!response.result || response.result.isError) throw new Error("tool failed");
    return;
  }
}

createInterface({ input: process.stdin }).on("line", async line => {
  const { method, params, id, result: answer, jsonrpc } = JSON.parse(line);
  if (jsonrpc !== "2.0") process.exit(1);
  if (method === "initialize") return result(id, { protocolVersion: 1 });
  if (method === "session/new" && process.argv.includes("--signed-out")) return send({ id, error: { code: -32000, message: "authentication required" } });
  if (method === "session/new" || method === "session/load") {
    const sessionId = params.sessionId || randomUUID();
    sessions.set(sessionId, params.mcpServers[0]);
    return result(id, { sessionId });
  }
  if (method === "session/resume") return send({ id, error: { code: -32601, message: "use load" } });
  if (answer) {
    const pending = waiting.get(id);
    waiting.delete(id);
    text(pending.sessionId, "answer " + answer.outcome.optionId);
    return result(pending.id, { stopReason: "end_turn" });
  }
  const { sessionId } = params;
  if (method === "session/cancel") return result(waiting.get(sessionId), { stopReason: "cancelled" });
  if (method !== "session/prompt") return result(id, {});
  const input = params.prompt[0].text;
  const server = sessions.get(sessionId);
  if (input.includes("disconnect")) process.exit(1);
  if (server.name === "youhaness_coordinator" && input.includes("delegate")) await tool(server, "spawn_thread", { title: "Demo", task: "work", kind: "research" });
  if (input.includes("wait here")) {
    waiting.set(sessionId, id);
    return text(sessionId, "started");
  }
  if (waiting.has(sessionId)) {
    result(waiting.get(sessionId), { stopReason: "end_turn" });
    waiting.delete(sessionId);
  }
  if (input.includes("permission")) {
    const request = randomUUID();
    waiting.set(request, { id, sessionId });
    return send({ id: request, method: "session/request_permission", params: {
      sessionId, toolCall: { toolCallId: "t", kind: "execute", rawInput: { CommandLine: "echo demo" } },
      options: [{ kind: "allow_always", optionId: "always" }, { kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }]
    } });
  }
  if (input.includes("manual")) await tool(server, "update_checklist", { text: "✓ Manual" });
  update(sessionId, { sessionUpdate: "plan", entries: [{ content: "Review", status: "in_progress" }] });
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hidden" } });
  text(sessionId, "OK " + server.name);
  result(id, { stopReason: "end_turn" });
});
