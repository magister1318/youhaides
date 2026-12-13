import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { JsonRpcPeer } from "../codex/rpc.ts";
import type { AccountState } from "../types.ts";
type Usage = AccountState["usage"];

type Session = {
  cwd: string; coordinator: boolean; instructions: string; servers: Record<string, unknown>;
  starting?: boolean; cancelled?: boolean;
  resume: boolean; model: string; effort: string | null;
  queued?: unknown[];
  result?: Promise<unknown>;
  running?: { send: (msg: unknown) => void; stop: () => void; pending: number };
};
const entries = (pairs: {name: string; value: string}[] = []) => Object.fromEntries(pairs.map(p => [p.name, p.value]));
function serverConfig(servers: any[]) {
  return Object.fromEntries(servers.map(s => [s.name, s.url
    ? { type: s.type ?? "http", url: s.url, headers: entries(s.headers) }
    : { type: "stdio", command: s.command, args: s.args, env: entries(s.env) }]));
}

function tool(id: string, name: string, input: any) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const kind = /^(Bash|PowerShell)$/.test(name) ? "execute" : /^(Edit|Write|NotebookEdit)$/.test(name) ? "edit"
    : name === "Read" ? "read" : /^(Glob|Grep)$/.test(name) ? "search" : "other";
  return { toolCallId: id, kind, name, title: input?.file_path ? name + " " + input.file_path : name,
    rawInput: mcp ? { ServerName: mcp[1], ToolName: mcp[2], Arguments: input } : input };
}

/** Claude Code stream-json reports fractions and Unix seconds. Never relay raw events. */
export function claudeUsage(info: any): Usage {
  function read(key: string, windowMins: number) {
    const w = info?.unifiedWindows?.[key] ?? (info?.rateLimitType === key ? info : null);
    const fraction = w?.utilization;
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return null;
    const resetsAt = Number.isFinite(w.resetsAt) ? w.resetsAt * 1000 : null;
    if (resetsAt !== null && resetsAt <= Date.now()) return null;
    return { usedPercent: Math.round(fraction * 100), windowMins, resetsAt };
  }
  const primary = read("five_hour", 300);
  const secondary = read("seven_day", 10080);
  return primary || secondary ? { primary, secondary } : null;
}

const native = join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude");

export class ClaudeCli {
  private sessions = new Map<string, Session>();
  constructor(readonly command: string[] = [process.env.YOUHANESS_CLAUDE_BIN ||
    (existsSync(native) ? native : "claude")]) {}

  connect() {
    const client: JsonRpcPeer = new JsonRpcPeer(msg => server.receive(msg));
    const server: JsonRpcPeer = new JsonRpcPeer(msg => client.receive(msg));
    server.on("request", ({ id, method, params }) => {
      void this.request(method, params, server).then(value => server.respond(id, value), error =>
        server.respondError(id, { code: -32000, message: String(error.message ?? error) }));
    });
    server.on("notification", ({ method, params }) => {
      if (method === "session/cancel") this.cancel(params.sessionId);
    });
    client.once("close", () => { this.stop(); server.close(); });
    return client;
  }

  stop() { for (const id of this.sessions.keys()) this.cancel(id); }
  cancel(id: string) {
    const s = this.sessions.get(id);
    if (s?.starting) s.cancelled = true;
    s?.running?.stop();
  }

  async request(method: string, params: any, hub: JsonRpcPeer): Promise<any> {
    if (method === "initialize") return { protocolVersion: 1 };
    if (method === "session/new" || method === "session/resume") {
      const id = method === "session/new" ? randomUUID() : params.sessionId;
      if (this.sessions.get(id)?.starting) throw new Error("Claude Code is busy");
      this.sessions.set(id, {
        cwd: params.cwd, coordinator: params.mcpServers[0].name === "youhaness_coordinator",
        instructions: params._meta?.antigravity?.systemPrompt?.append ?? "",
        servers: serverConfig(params.mcpServers), resume: method === "session/resume", model: "sonnet", effort: params.mcpServers[0].name === "youhaness_coordinator" ? "low" : "high",
      });
      return { sessionId: id };
    }
    const id = params.sessionId;
    const s = this.sessions.get(id);
    if (!s) throw new Error("Unknown Claude session");
    if (method === "session/close") { s.running?.stop(); this.sessions.delete(id); return {}; }
    if (method !== "session/prompt") throw new Error("Unknown Claude request");
    const content = params.prompt.map((b: any) => b.type === "image"
      ? { type: "image", source: { type: "base64", media_type: b.mimeType, data: b.data } } : b);
    const message = { type: "user", session_id: id, parent_tool_use_id: null, message: { role: "user", content } };
    if (s.running && s.running.pending > 0) {
      s.running.pending++;
      s.running.send(message);
      return s.result;
    }
    if (s.starting && !s.running) {
      (s.queued ??= []).push(message);
      return s.result;
    }
    if (s.starting) throw new Error("Claude Code is busy");
    s.starting = true;
    try { s.result = this.execute(s, id, message, hub); return await s.result; }
    finally { delete s.starting; delete s.cancelled; delete s.queued; }
  }

  private async execute(s: Session, id: string, message: unknown, hub: JsonRpcPeer) {
    const dir = await mkdtemp(join(tmpdir(), "youhaness-claude-"));
    try {
      const config = join(dir, "mcp.json"), instructions = join(dir, "instructions.txt");
      await writeFile(config, JSON.stringify({ mcpServers: s.servers }), { mode: 0o600 });
      await writeFile(instructions, s.instructions, { mode: 0o600 });
      const [bin, ...prefix] = this.command;
      const args = [...prefix, "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
        "--include-partial-messages", "--permission-mode", "default", "--permission-prompt-tool", "stdio",
        "--strict-mcp-config", "--mcp-config", config, "--append-system-prompt-file", instructions,
        "--setting-sources", "user", "--model", s.model, s.resume ? "--resume" : "--session-id", id];
      if (s.effort) args.push("--effort", s.effort);
      if (s.coordinator) args.push("--tools", "Read,Glob,Grep");
      if (s.cancelled) return { stopReason: "cancelled" };
      const child = spawn(bin!, args, { cwd: s.cwd, windowsHide: true, stdio: "pipe" });
      const send = (v: unknown) => { if (child.stdin.writable) child.stdin.write(JSON.stringify(v) + "\n"); };
      let cancelled = false, failure = "", streamed = false, final: any;
      let receivedLimits = false;
      const publishUsage = (usage: Usage) => {
        hub.notify("usage", { sessionId: id, usage });
      };
      const active = s.running = { send, pending: 1, stop: () => { cancelled = true; child.kill(); } };
      const done = new Promise<void>(resolve => {
        child.once("error", e => { failure = e.message; });
        child.once("close", () => resolve());
      });
      child.stdin.on("error", () => {});
      child.stderr.on("data", b => { failure = (failure + String(b)).slice(-500); });
      const update = (update: unknown) => hub.notify("session/update", { sessionId: id, update });
      const text = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      send(message);
      for (const queued of s.queued ?? []) { active.pending++; send(queued); }
      delete s.queued;
      try {
        for await (const line of createInterface({ input: child.stdout })) {
          let msg: any;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.type === "rate_limit_event") {
            receivedLimits = true;
            publishUsage(claudeUsage(msg.rate_limit_info));
          } else if (msg.type === "control_request") {
            const req = msg.request;
            const reply = (allow: boolean) => send({ type: "control_response", response: { subtype: "success",
              request_id: msg.request_id, response: allow ? { behavior: "allow", updatedInput: req.input }
                : { behavior: "deny", message: "Permission denied." } } });
            if (req?.subtype !== "can_use_tool") { reply(false); continue; }
            const toolCall = tool(req.tool_use_id ?? msg.request_id, req.tool_name, req.input);
            void hub.request<any>("session/request_permission", { sessionId: id, toolCall, options: [
              { optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" },
            ] }, { timeoutMs: 0 }).then(v => reply(v?.outcome?.optionId === "yes"), () => reply(false));
          } else if (msg.type === "system" && msg.subtype === "init") {
            if (msg.session_id !== id) throw new Error("Claude session mismatch");
            s.resume = true;
          } else if (msg.type === "stream_event" && !msg.parent_tool_use_id && msg.event?.delta?.type === "text_delta") {
            streamed = true;
            text(msg.event.delta.text);
          } else if (msg.type === "assistant" && !msg.parent_tool_use_id) {
            for (const b of msg.message.content) {
              if (b.type === "text" && !streamed) text(b.text);
              if (b.type === "tool_use") update({ sessionUpdate: "tool_call", ...tool(b.id, b.name, b.input), status: "in_progress" });
            }
            streamed = false;
          } else if (msg.type === "user" && Array.isArray(msg.message?.content)) {
            for (const b of msg.message.content) if (b.type === "tool_result") update({
              sessionUpdate: "tool_call_update", toolCallId: b.tool_use_id, status: b.is_error ? "failed" : "completed",
            });
          } else if (msg.type === "result") {
            if (--active.pending > 0 && !msg.is_error) continue;
            final = msg;
            child.stdin.end();
          }
        }
      } finally {
        if (!final) child.kill();
        await done;
        delete s.running;
      }
      if (cancelled) return { stopReason: "cancelled" };
      if (!receivedLimits) publishUsage(null);
      if (!final || final.is_error || final.subtype !== "success")
        throw new Error(final?.result || final?.errors?.join(" ") || failure || "Claude Code stopped");
      s.resume = true;
      return { stopReason: "end_turn", usage: { totalTokens: (final.usage?.input_tokens ?? 0) + (final.usage?.output_tokens ?? 0) } };
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}
