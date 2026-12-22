import { APP_VERSION } from "../version.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { CLAUDE_MODEL, CLAUDE_TURN, ClaudeCli } from "./claude.ts";
import { type JsonRpcPeer, JsonRpcConnection, RpcRequestError, type IncomingNotification, type IncomingRequest } from "../codex/rpc.ts";
import { modelName } from "../engines.ts";
import { t } from "../i18n.ts";
import type { OrchestratorContext } from "../orchestrator/context.ts";
import { id, type PendingApproval } from "../orchestrator/shared.ts";
import type { Thread } from "../types.ts";
import { describeAcpPermission, acpApprovalAnswer } from "./approvals.ts";
import { acpMcpServerName, AcpEventMapper } from "./events.ts";
import { expandAcpPromptImages } from "./images-node.ts";
import type { AcpPromptResult, AcpSessionNewResult } from "./protocol.ts";
import { ToolRelay } from "./relay.ts";

type Context = Pick<OrchestratorContext, "runners" | "onNotification" | "callTool" | "store" | "emitUi" | "setState" | "approvals" | "addMessage">;
interface Session {
  thread: Thread;
  runnerId: string;
  mapper: AcpEventMapper;
  ctx: Context;
  generation: number;
  prefix?: string;
  stopping?: boolean;
  /** Generation of a turn Claude Code started by itself (see `CLAUDE_TURN`). */
  ownRun?: number;
  /** The picked model the person was told could not be used, so each turn does not repeat it. */
  toldModel?: string;
}

export function agyError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/ENOENT|EACCES/.test(message)) return t("agy.missing");
  if (/auth|login|sign.?in|credential|token|401/i.test(message)) return t("agy.login");
  return t("agy.failed", { message });
}

/** Lazily starts one local CLI. No account or service configuration is copied from Codex. */
export class LocalAcpEngine {
  private readonly sessions = new Map<string, Session>();
  private readonly relay = new ToolRelay();
  private child?: ChildProcess;
  private ready?: Promise<JsonRpcPeer>;
  private rpc?: JsonRpcPeer;

  constructor(private readonly command: [string, ...string[]] = [process.env.YOUHANESS_AGY_BIN || "agy", "acp"], private readonly claude?: ClaudeCli) {}

  private get prefix() { return this.claude ? "claude:" : "agy:"; }

  private async start() {
    const [exe, ...args] = this.command;
    const child = this.claude ? undefined : spawn(exe, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.child = child;
    const rpc = this.claude?.connect() ?? new JsonRpcConnection(child!.stdout, child!.stdin, { jsonrpc: true });
    this.rpc = rpc;
    child?.stdout.on("error", () => rpc.close());
    child?.once("error", e => { rpc.failPending(e.message); rpc.close(); });
    child?.once("exit", () => rpc.close());
    rpc.once("close", () => {
      if (this.rpc !== rpc) return;
      this.ready = this.rpc = undefined;
      for (const s of this.sessions.values()) {
        this.finish(s, "failed", t("agy.closed"));
        this.relay.revoke(s.thread);
      }
      this.sessions.clear();
      child?.kill();
    });
    rpc.on("notification", ({ method, params }: IncomingNotification) => {
      if (method === "usage" && this.claude) {
        const session = this.sessions.get(params.sessionId);
        const runner = session?.ctx.runners.get(session.runnerId);
        if (session && runner) {
          runner.info.claudeUsage = params.usage;
          session.ctx.emitUi({ type: "runner", runner: runner.info });
        }
        return;
      }
      if (method === CLAUDE_TURN && this.claude) return this.claudeRun(params);
      if (method === CLAUDE_MODEL && this.claude) {
        const s = this.sessions.get(params.sessionId);
        if (!s || s.toldModel === params.picked) return;
        s.toldModel = params.picked;
        s.ctx.addMessage(s.thread.id, "system", t("claude.model_fallback", { model: modelName(params.picked), used: modelName(params.used) }));
        return;
      }
      if (method !== "session/update") return;
      const s = this.sessions.get(params?.sessionId);
      const turnId = s?.thread.activeTurnId;
      if (!s || !turnId || s.stopping || !params.update) return;
      // Private thought chunks are never added to the public conversation or backup.
      if (params.update.sessionUpdate === "agent_thought_chunk") return;
      for (const n of s.mapper.handleUpdate(params.update, turnId)) s.ctx.onNotification(s.runnerId, n);
    });
    rpc.on("request", (req: IncomingRequest) => this.permission(rpc, req));
    try {
      const hello = await rpc.request("initialize", {
        protocolVersion: 1, clientInfo: { name: "youhaness", version: APP_VERSION },
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }, { timeoutMs: 30000 });
      if (hello?.protocolVersion !== 1) throw new Error("Unsupported ACP version");
      return rpc;
    } catch (e) {
      rpc.close();
      throw e;
    }
  }

  async ensure(ctx: Context, thread: Thread, runnerId: string, instructions: string) {
    const rpc = await (this.ready ??= this.start());
    const previous = thread.codexThreadId;
    if (previous && !previous.startsWith(this.prefix)) throw new Error("Unexpected engine session");
    const sessionId = previous?.slice(this.prefix.length);
    if (sessionId && this.sessions.get(sessionId)?.thread === thread) return;
    const server = await this.relay.bind(thread, ctx.callTool);
    const base = { cwd: thread.cwd, mcpServers: [server], ...(sessionId ? { sessionId } : {}) };
    const open = async (params: object) => {
      const opts = { timeoutMs: 60000 };
      try {
        return await rpc.request<AcpSessionNewResult>(sessionId ? "session/resume" : "session/new", params, opts);
      } catch (e) {
        if (sessionId && e instanceof RpcRequestError && e.error.code === -32601)
          return rpc.request<AcpSessionNewResult>("session/load", params, opts);
        throw e;
      }
    };
    let res, prefix;
    try {
      res = await open({ ...base, _meta: { antigravity: { systemPrompt: { append: instructions } } } });
    } catch (e) {
      if (!(e instanceof RpcRequestError) || e.error.code !== -32602) {
        this.relay.revoke(thread);
        throw e;
      }
      res = await open(base);
      prefix = instructions + "\n\n";
    }
    const key = sessionId ?? res.sessionId;
    if (!key || this.sessions.has(key) || this.rpc !== rpc || ctx.store.thread(thread.id) !== thread)
      throw new Error("Invalid Antigravity session");
    thread.codexThreadId = this.prefix + key;
    this.sessions.set(key, { thread, runnerId, ctx, mapper: new AcpEventMapper(thread.codexThreadId), generation: 0, prefix });
    ctx.store.touch();
  }

  prompt(thread: Thread, text: string, images?: string[], choice?: { model: string; effort: string }) {
    const rpc = this.rpc;
    const sessionId = thread.codexThreadId!.slice(this.prefix.length);
    const s = this.sessions.get(sessionId);
    if (!s || !rpc || s.stopping) throw new Error(t(this.claude ? "claude.failed" : "agy.closed"));
    const generation = ++s.generation;
    if (!thread.activeTurnId) {
      s.mapper.resetTurn();
      s.ctx.onNotification(s.runnerId, { method: "turn/started", params: {
        threadId: thread.codexThreadId, turn: { id: randomUUID(), status: "inProgress" },
      } });
    } else {
      for (const n of s.mapper.flush(thread.activeTurnId)) s.ctx.onNotification(s.runnerId, n);
    }
    const params = expandAcpPromptImages({ sessionId, prompt: [{ type: "text", text: (s.prefix ?? "") + text }],
      _meta: { youhaness: { images } } });
    if (this.claude && choice) Object.assign(params, { choice });
    s.prefix = undefined;
    // Steering supersedes the old prompt. Only the latest response finishes the turn.
    void rpc.request<AcpPromptResult>("session/prompt", params).then(result => {
      if (s.generation !== generation) return;
      const reason = result?.stopReason;
      if (s.stopping || reason === "cancelled") this.finish(s, "interrupted");
      else if (reason === "end_turn") this.finish(s, "completed");
      else this.finish(s, "failed", agyError(reason));
    }, e => {
      if (s.generation === generation) this.finish(s, "failed", this.claude ? t("claude.failed") : agyError(e));
    });
  }

  /**
   * Claude Code ran again by itself after a background command ended. Show the run as
   * a turn of its own; a prompt sent meanwhile takes the turn over and finishes it.
   */
  private claudeRun(params: { sessionId: string; state: string; stopReason?: string }) {
    const s = this.sessions.get(params.sessionId);
    if (!s || s.stopping) return;
    const { thread } = s;
    if (params.state === "started") {
      if (thread.activeTurnId) return;
      s.mapper.resetTurn();
      s.ownRun = ++s.generation;
      s.ctx.onNotification(s.runnerId, { method: "turn/started", params: {
        threadId: thread.codexThreadId, turn: { id: randomUUID(), status: "inProgress" },
      } });
    } else if (params.state === "ended" && s.ownRun === s.generation) {
      s.ownRun = undefined;
      if (params.stopReason === "end_turn") this.finish(s, "completed");
      else if (params.stopReason === "cancelled") this.finish(s, "interrupted");
      else this.finish(s, "failed", t("claude.failed"));
    }
  }

  private permission(rpc: JsonRpcPeer, { id: rpcId, method, params }: IncomingRequest) {
    if (method !== "session/request_permission")
      return rpc.respondError(rpcId, { code: -32601, message: "Unsupported ACP method" });
    const s = this.sessions.get(params?.sessionId);
    if (!s?.thread.activeTurnId || s.stopping || !params.toolCall || !Array.isArray(params.options))
      return rpc.respond(rpcId, { outcome: { outcome: "cancelled" } });
    const { thread, ctx, runnerId } = s;
    const cached = s.mapper.getToolCall(params.toolCall.toolCallId);
    const shown = describeAcpPermission(params, thread.cwd, undefined, cached);
    if (thread.kind === "coordinator" && (shown.kind !== "mcpTool" || acpMcpServerName({ ...cached, ...params.toolCall }) !== "youhaness_coordinator"))
      return rpc.respond(rpcId, acpApprovalAnswer(params, "decline"));
    if (thread.alwaysAllow) return rpc.respond(rpcId, acpApprovalAnswer(params, "accept"));
    const card = { id: id("apr"), threadId: thread.id, ...shown, createdAt: Date.now() };
    const pending: PendingApproval = { ...card, runnerId, rpcId, params, stateBefore: "working" };
    ctx.approvals.set(card.id, pending);
    ctx.setState(thread, "blocked");
    ctx.emitUi({ type: "approval", approval: card });
  }

  respond(a: PendingApproval, decision: Parameters<typeof acpApprovalAnswer>[1]) {
    this.rpc?.respond(a.rpcId, acpApprovalAnswer(a.params, decision));
  }

  private finish(s: Session, status: string, message?: string) {
    const { thread, ctx, runnerId } = s;
    const turnId = thread.activeTurnId;
    if (!turnId) return;
    s.generation++;
    s.stopping = false;
    for (const [key, a] of ctx.approvals) if (a.threadId === thread.id) {
      this.respond(a, "cancel");
      ctx.approvals.delete(key);
      ctx.emitUi({ type: "approvalResolved", id: key });
    }
    for (const n of s.mapper.flush(turnId)) ctx.onNotification(runnerId, n);
    if (thread.state === "blocked") ctx.setState(thread, "working");
    ctx.onNotification(runnerId, { method: "turn/completed", params: { threadId: thread.codexThreadId,
      turn: { id: turnId, status, error: message ? { message } : null } } });
  }

  cancel(thread: Thread) {
    const sessionId = thread.codexThreadId?.slice(this.prefix.length);
    const s = sessionId && this.sessions.get(sessionId);
    if (!s || !thread.activeTurnId) return;
    s.stopping = true;
    this.rpc?.notify("session/cancel", { sessionId });
    for (const [key, a] of s.ctx.approvals) if (a.threadId === thread.id) {
      this.respond(a, "cancel");
      s.ctx.approvals.delete(key);
      s.ctx.emitUi({ type: "approvalResolved", id: key });
    }
  }

  forget(thread: Thread) {
    this.cancel(thread);
    this.relay.revoke(thread);
    const sessionId = thread.codexThreadId?.slice(this.prefix.length);
    if (!sessionId) return;
    const session = this.sessions.get(sessionId);
    if (session) session.generation++;
    this.sessions.delete(sessionId);
    void this.rpc?.request("session/close", { sessionId }, { timeoutMs: 5000 }).catch(() => {});
  }

  close() {
    this.rpc?.close();
    this.child?.kill();
    this.relay.close();
  }
}
