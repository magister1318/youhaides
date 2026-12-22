import {watchChecklist,noteTool,checklistNudge} from "./checklistNudge.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { JsonRpcPeer } from "../codex/rpc.ts";
import { claudeChoice, ENGINES } from "../engines.ts";
import type { AccountState } from "../types.ts";
type Usage = AccountState["usage"];

type Input = { uuid: string };
type Reply = { stopReason: string; usage?: { totalTokens: number } };
/** One live Claude Code process. It can outlive the turn that started it (see `execute`). */
type Proc = {
  /** Sends input into this process. Null once the process no longer takes input. */
  prompt: (input: Input) => Promise<Reply> | null;
  stop: () => void;
  /** Set when this process was stopped. Kept, so input waiting behind it can tell. */
  cancelled: boolean;
  exited: Promise<void>;
};
/** A process being prepared. Input that arrives meanwhile joins its first turn. */
type Launch = { cancelled: boolean; queued: Input[]; result?: Promise<Reply> };
type Session = {
  cwd: string; coordinator: boolean; instructions: string; servers: Record<string, unknown>;
  resume: boolean; model: string; effort: string;
  launching?: Launch;
  running?: Proc;
};
/**
 * ACP extension notification. Claude Code runs again by itself when a background
 * command it started ends; this tells the engine such a run started or ended, so it
 * shows as a turn of its own instead of being dropped.
 */
export const CLAUDE_TURN = "_youhaness/turn";
/** ACP extension notification: Claude Code answered with another model than the one picked. */
export const CLAUDE_MODEL = "_youhaness/model";
/** Stands in when the picked model is busy, unknown to this Claude Code or not in the plan. */
const FALLBACK_MODEL = ENGINES.claude.defaults.worker.model!;
/** How long a finished turn may wait for background commands it started. */
export const BACKGROUND_WAIT_MS = 30_000;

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
    (existsSync(native) ? native : "claude")], readonly backgroundWaitMs = BACKGROUND_WAIT_MS) {}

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
    if (s?.launching) s.launching.cancelled = true;
    s?.running?.stop();
  }

  async request(method: string, params: any, hub: JsonRpcPeer): Promise<any> {
    if (method === "initialize") return { protocolVersion: 1 };
    if (method === "session/new" || method === "session/resume") {
      const id = method === "session/new" ? randomUUID() : params.sessionId;
      const previous = this.sessions.get(id);
      if (previous?.launching) throw new Error("Claude Code is busy");
      // A process left running for background commands belongs to the old session object.
      previous?.running?.stop();
      this.sessions.set(id, {
        cwd: params.cwd, coordinator: params.mcpServers[0].name === "youhaness_coordinator",
        instructions: params._meta?.antigravity?.systemPrompt?.append ?? "",
        servers: serverConfig(params.mcpServers), resume: method === "session/resume",
        ...claudeChoice(params.mcpServers[0].name === "youhaness_coordinator" ? "coordinator" : "worker"),
      });
      return { sessionId: id };
    }
    const id = params.sessionId;
    const s = this.sessions.get(id);
    if (!s) throw new Error("Unknown Claude session");
    if (method === "session/close") { s.running?.stop(); this.sessions.delete(id); return {}; }
    if (method !== "session/prompt") throw new Error("Unknown Claude request");
    // Picked in the app for this turn. A process still running takes a new model with its next turn
    // (see `prompt`); a new effort needs a new process.
    if (params.choice) Object.assign(s, params.choice);
    const content = params.prompt.map((b: any) => b.type === "image"
      ? { type: "image", source: { type: "base64", media_type: b.mimeType, data: b.data } } : b);
    const message = { type: "user", uuid:randomUUID(), session_id: id, parent_tool_use_id: null, message: { role: "user", content } };
    const proc = s.running;
    if (proc) {
      const joined = proc.prompt(message);
      if (joined) return joined;
      // A closed stdin rejected this input before writing. Wait for cleanup, then send
      // once, unless the run it was queued behind was stopped. The stop is read from that
      // process, which keeps it, not from the session, which the next run resets.
      await proc.exited;
      if (this.sessions.get(id) !== s || proc.cancelled) return { stopReason: "cancelled" };
      return this.request("session/prompt", params, hub);
    }
    if (s.launching) {
      s.launching.queued.push(message);
      return s.launching.result;
    }
    const launch: Launch = s.launching = { cancelled: false, queued: [] };
    try { launch.result = this.execute(s, id, message, hub, launch); return await launch.result; }
    finally { if (s.launching === launch) delete s.launching; }
  }

  /**
   * Starts Claude Code and resolves when the turn for `message` ends.
   *
   * A successful result normally ends the turn and the process. When Claude left a
   * background command running (for example a dev server), the turn waits at most
   * `backgroundWaitMs` for it, so a short command can still finish inside the turn.
   * After that the turn ends but the process keeps running with stdin open: closing
   * stdin does not stop Claude Code from waiting for its background commands, and an
   * open stdin lets the next message join the same process. When a background command
   * ends, Claude Code runs again on its own. The engine has no prompt open then and drops
   * updates outside a turn, so such a run is announced with `CLAUDE_TURN` and shown as a
   * new turn of its own. The process ends once nothing runs in the background.
   */
  private async execute(s: Session, id: string, message: Input, hub: JsonRpcPeer, launch: Launch): Promise<Reply> {
    const dir = await mkdtemp(join(tmpdir(), "youhaness-claude-"));
    const removeDir = () => rm(dir, { recursive: true, force: true });
    let child;
    try {
      const config = join(dir, "mcp.json"), instructions = join(dir, "instructions.txt");
      await writeFile(config, JSON.stringify({ mcpServers: s.servers }), { mode: 0o600 });
      await writeFile(instructions, s.instructions, { mode: 0o600 });
      const [bin, ...prefix] = this.command;
      const args = [...prefix, "-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json",
        "--include-partial-messages", "--permission-mode", "default", "--permission-prompt-tool", "stdio",
        "--strict-mcp-config", "--mcp-config", config, "--append-system-prompt-file", instructions,
        "--setting-sources", "user", "--model", s.model, s.resume ? "--resume" : "--session-id", id];
      args.push("--effort", s.effort);
      if (s.model !== FALLBACK_MODEL) args.push("--fallback-model", FALLBACK_MODEL);
      if (s.coordinator) args.push("--tools", "Read,Glob,Grep");
      if (launch.cancelled) { await removeDir(); return { stopReason: "cancelled" }; }
      child = spawn(bin!, args, { cwd: s.cwd, windowsHide: true, stdio: "pipe" });
    } catch (e) {
      await removeDir();
      throw e;
    }
    return this.run(s, id, message, hub, launch, child, removeDir);
  }

  private run(s: Session, id: string, message: Input, hub: JsonRpcPeer, launch: Launch,
    child: ReturnType<typeof spawn>, removeDir: () => Promise<void>): Promise<Reply> {
    const stdin = child.stdin!, stdout = child.stdout!, stderr = child.stderr!;
    const send = (v: unknown) => { if (stdin.writable) stdin.write(JSON.stringify(v) + "\n"); };
    let failure = "", ended = false, receivedLimits = false;
    const publishUsage = (usage: Usage) => {
      hub.notify("usage", { sessionId: id, usage });
    };
    const pending = new Set<string>();
    const started = new Set<string>();
    const queued = new Set<string>();
    const background = new Set<string>();
    let notified = false;
    /** A success result whose turn waits for background commands. */
    let held: any;
    let idle: ReturnType<typeof setTimeout> | undefined, cap: ReturnType<typeof setTimeout> | undefined;
    type Turn = { promise: Promise<Reply>; resolve: (r: Reply) => void; reject: (e: Error) => void; own: boolean };
    let turn: Turn | null = null;
    const openTurn = (own: boolean): Turn => {
      let resolve!: Turn["resolve"], reject!: Turn["reject"];
      const promise = new Promise<Reply>((a, b) => { resolve = a; reject = b; });
      promise.catch(() => {}); // a run Claude started itself may have no prompt waiting on it
      turn = { promise, resolve, reject, own };
      if (!own) hub.notify(CLAUDE_TURN, { sessionId: id, state: "started" });
      return turn;
    };
    /** Claude Code works without input from us: make sure a turn shows it. */
    const working = () => turn ?? openTurn(false);
    const clearTimers = () => { clearTimeout(idle); clearTimeout(cap); idle = cap = undefined; };
    const success = (result: any): Reply => {
      if (!receivedLimits) publishUsage(null);
      s.resume = true;
      return { stopReason: "end_turn", usage: { totalTokens: (result.usage?.input_tokens ?? 0) + (result.usage?.output_tokens ?? 0) } };
    };
    const closeTurn = (outcome: Reply | Error) => {
      const t = turn;
      held = undefined;
      clearTimers();
      if (!t) return;
      turn = null;
      if (outcome instanceof Error) t.reject(outcome); else t.resolve(outcome);
      if (!t.own) hub.notify(CLAUDE_TURN, { sessionId: id, state: "ended",
        stopReason: outcome instanceof Error ? "failed" : outcome.stopReason });
    };
    const endInput = () => { ended = true; stdin.end(); };
    const resume = () => { clearTimers(); held = undefined; };
    // A notification may join the current run or trigger another init. Allow a brief
    // handoff once all tracked work has ended; never hold the turn past the cap.
    const hold = () => {
      clearTimeout(idle);
      if (!held) return;
      if (!background.size) idle = setTimeout(() => { closeTurn(success(held)); endInput(); }, 1000);
      cap ??= setTimeout(() => closeTurn(success(held)), this.backgroundWaitMs);
    };
    let exited!: () => void, model = s.model;
    const proc: Proc = {
      prompt: input => {
        if (ended || proc.cancelled || !stdin.writable) return null;
        if (!turn && s.model !== model) {
          model = s.model;
          send({ type: "control_request", request_id: "youhaness-model-" + input.uuid, request: { subtype: "set_model", model } });
        }
        const t = turn ?? openTurn(true);
        resume();
        pending.add(input.uuid);
        send(input);
        return t.promise;
      },
      stop: () => { proc.cancelled = true; child.kill(); },
      cancelled: false,
      exited: new Promise<void>(resolve => { exited = resolve; }),
    };
    s.running = proc;
    if (s.launching === launch) delete s.launching;
    const done = new Promise<void>(resolve => {
      child.once("error", e => { failure = e.message; });
      child.once("close", () => resolve());
    });
    stdin.on("error", () => {});
    stderr.on("data", b => { failure = (failure + String(b)).slice(-500); });
    const update = (update: unknown) => {
      working();
      hub.notify("session/update", { sessionId: id, update });
    };
    const text = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    const watch = !s.coordinator ? watchChecklist(Date.now()) : null;
    let hooked = !!watch;
    const ownCalls = new Set<string>();
    const initId = "youhaness-init-" + message.uuid;
    // The PostToolUse hook only adds the checklist reminder. If Claude Code rejects it,
    // the session goes on without reminders.
    if (watch) send({ type: "control_request", request_id: initId, request: { subtype: "initialize",
      hooks: { PostToolUse: [{ matcher: "*", hookCallbackIds: ["youhaness_checklist"] }] } } });
    const first = proc.prompt(message)!;
    for (const input of launch.queued) proc.prompt(input);
    launch.queued.length = 0;
    // Text shown while streaming, per assistant message id, one entry per text block in
    // order. The final assistant message repeats those blocks; only what the stream
    // missed is shown again.
    const streamedText = new Map<string, string[]>();
    const finalBlocks = new Map<string, number>();
    const slots = new Map<number, number>();
    let streaming = "";
    const blocks = (messageId: string) => streamedText.get(messageId) ?? streamedText.set(messageId, []).get(messageId)!;
    const squash = (v: string) => v.replace(/\s+/g, "");
    void (async () => {
      try {
        for await (const line of createInterface({ input: stdout })) {
          let msg: any;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.type === "rate_limit_event") {
            receivedLimits = true;
            publishUsage(claudeUsage(msg.rate_limit_info));
          } else if (msg.type === "control_response") {
            if (msg.response?.request_id === initId && msg.response.subtype === "error") hooked = false;
          } else if (msg.type === "control_request") {
            const req = msg.request;
            const reply = (allow: boolean) => send({ type: "control_response", response: { subtype: "success",
              request_id: msg.request_id, response: allow ? { behavior: "allow", updatedInput: req.input }
                : { behavior: "deny", message: "Permission denied." } } });
            if (req?.subtype === "hook_callback") {
              // Always answer, or Claude waits for the hook. Subagent tools get nothing.
              // Verified against Claude Code 2.1: `tool_use_id` is on the request, the
              // tool name in `input.tool_name`.
              const nudge = hooked && watch && req.callback_id === "youhaness_checklist" && ownCalls.delete(req.tool_use_id)
                ? checklistNudge(watch, String(req.input?.tool_name ?? ""), Date.now()) : null;
              send({ type: "control_response", response: { subtype: "success", request_id: msg.request_id,
                response: nudge ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: nudge } } : {} } });
              continue;
            }
            if (req?.subtype !== "can_use_tool") { reply(false); continue; }
            working();
            const toolCall = tool(req.tool_use_id ?? msg.request_id, req.tool_name, req.input);
            void hub.request<any>("session/request_permission", { sessionId: id, toolCall, options: [
              { optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" },
            ] }, { timeoutMs: 0 }).then(v => reply(v?.outcome?.optionId === "yes"), () => reply(false));
          } else if (msg.type === "system" && msg.subtype === "init") {
            if (msg.session_id !== id) throw new Error("Claude session mismatch");
            resume();
            working();
            notified = false;
            s.resume = true;
          } else if (msg.type === "system" && msg.session_id === id) {
            // A background command can trigger another Claude run (including
            // permission requests) after the original command's result.
            if (msg.subtype === "model_fallback" && msg.fallback_model)
              hub.notify(CLAUDE_MODEL, { sessionId: id, picked: s.model, used: String(msg.fallback_model) });
            if (msg.subtype === "background_tasks_changed" && Array.isArray(msg.tasks)) {
              background.clear();
              for (const task of msg.tasks) if (task?.task_id) background.add(task.task_id);
            } else if (msg.subtype === "task_started" && msg.is_backgrounded && msg.task_id) {
              background.add(msg.task_id);
            } else if (msg.subtype === "task_notification" && msg.task_id) {
              background.delete(msg.task_id);
              notified = true;
            }
            if (msg.subtype === "status" && msg.status === "requesting") { resume(); working(); }
            else if (held) hold();
            else if (!turn && !background.size && !ended) {
              // Nothing runs any more. Let a follow-up run start, then let the process end.
              clearTimeout(idle);
              idle = setTimeout(() => { if (!turn) endInput(); }, 1000);
            }
          } else if (msg.type === "stream_event" && !msg.parent_tool_use_id) {
            const event = msg.event;
            if (event?.type === "message_start") {
              streaming = String(event.message?.id ?? "");
              slots.clear();
            } else if (event?.type === "content_block_start" && event.content_block?.type === "text") {
              slots.set(event.index, blocks(streaming).push("") - 1);
            } else if (event?.delta?.type === "text_delta") {
              const list = blocks(streaming);
              let slot = slots.get(event.index);
              if (slot === undefined) slots.set(event.index, slot = list.push("") - 1);
              list[slot] += event.delta.text;
              text(event.delta.text);
            }
          } else if (msg.type === "assistant" && !msg.parent_tool_use_id) {
            const messageId = String(msg.message?.id ?? "");
            const shown = streamedText.get(messageId) ?? [];
            let n = finalBlocks.get(messageId) ?? 0;
            for (const b of msg.message.content) {
              if (b.type === "text") {
                const streamed = shown[n++];
                if (streamed === undefined || !squash(b.text).startsWith(squash(streamed))) text(b.text);
                else if (b.text.startsWith(streamed) && b.text.length > streamed.length) text(b.text.slice(streamed.length));
              }
              if (b.type === "tool_use" && watch) { ownCalls.add(b.id); noteTool(watch, b.name, Date.now()); }
              if (b.type === "tool_use") update({ sessionUpdate: "tool_call", ...tool(b.id, b.name, b.input), status: "in_progress" });
            }
            finalBlocks.set(messageId, n);
          } else if (msg.type === "user" && Array.isArray(msg.message?.content)) {
            for (const b of msg.message.content) if (b.type === "tool_result") update({
              sessionUpdate: "tool_call_update", toolCallId: b.tool_use_id, status: b.is_error ? "failed" : "completed",
            });
          } else if (msg.type === "command_lifecycle" && msg.session_id === id && pending.has(msg.command_uuid)) {
            if (msg.state === "queued") queued.add(msg.command_uuid);
            if (msg.state === "started") {
              queued.delete(msg.command_uuid);
              started.add(msg.command_uuid);
            }
          } else if (msg.type === "result") {
            streamedText.clear();
            finalBlocks.clear();
            // Claude can absorb several inputs into one run. Its result covers all
            // started commands, while queued steers still need stdin for approvals.
            if (started.size) {
              for (const uuid of started) pending.delete(uuid);
              started.clear();
            } else {
              // Without lifecycle evidence, settle only one input as before.
              const first = pending.values().next().value;
              if (first && !queued.has(first)) pending.delete(first);
            }
            resume();
            if (msg.is_error || msg.subtype !== "success") {
              closeTurn(new Error(msg.result || msg.errors?.join(" ") || failure || "Claude Code stopped"));
              endInput();
              continue;
            }
            if (pending.size) continue;
            if (background.size || notified) {
              held = msg;
              hold();
              continue;
            }
            closeTurn(success(msg));
            endInput();
          }
        }
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      } finally {
        const result = held;
        clearTimers();
        if (!ended || turn) child.kill();
        await done;
        if (s.running === proc) delete s.running;
        await removeDir();
        if (proc.cancelled) closeTurn({ stopReason: "cancelled" });
        else if (result) closeTurn(success(result));
        else closeTurn(new Error(failure || "Claude Code stopped"));
        exited();
      }
    })();
    return first;
  }
}
