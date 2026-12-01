import { EventEmitter } from "node:events";
import { RpcRequestError, type IncomingNotification, type IncomingRequest, type JsonRpcPeer } from "./rpc.ts";
import type {
  AccountReadResponse,
  LoginStartParams,
  LoginStartResponse,
  McpServerStatus,
  ModelListResponse,
  RateLimitSnapshot,
  ThreadResumeParams,
  ThreadStartParams,
  Turn,
  TurnStartParams,
  TurnSteerParams,
} from "./protocol.ts";

export type TurnWithItems = Turn & { items?: Array<{ id: string; type: string }> };

const TURN_PAGE = 10;

/** Codex's answer for a thread whose history does not exist yet (no turn ever started). */
export function noHistoryYet(err: unknown): boolean {
  return err instanceof RpcRequestError && err.error.code === -32601 && /list_turns is not supported/.test(err.error.message);
}

/**
 * Typed calls to one Codex app-server over any JSON-RPC peer: a local child process
 * (CodexAppServer) or a PC runner reached over WebSocket from the hub.
 *
 * Re-emits "notification" and "request" from the peer.
 */
export class CodexClient extends EventEmitter {
  private peer?: JsonRpcPeer;

  get rpc(): JsonRpcPeer {
    if (!this.peer) throw new Error("app-server not started");
    return this.peer;
  }

  /** Route a peer's traffic through this client. The peer must already be initialized. */
  attach(peer: JsonRpcPeer, version: string | null = null): void {
    this.peer = peer;
    this.version = version;
    peer.on("notification", (n: IncomingNotification) => this.emit("notification", n));
    peer.on("request", (r: IncomingRequest) => this.emit("request", r));
  }

  /** Codex version reported by app-server at startup, if it said. */
  version: string | null = null;

  /** Usage and limits of the signed-in ChatGPT plan. */
  readRateLimits(): Promise<{ rateLimits: RateLimitSnapshot | null }> {
    return this.rpc.request("account/rateLimits/read", { excludeResetCreditDetails: true });
  }

  /** Effective Codex config (model, reasoning effort) as seen from a folder. */
  readConfig(cwd?: string): Promise<{ config: { model?: string | null; model_reasoning_effort?: string | null } }> {
    return this.rpc.request("config/read", { cwd: cwd ?? null });
  }

  readAccount(): Promise<AccountReadResponse> {
    return this.rpc.request("account/read", { refreshToken: false });
  }

  startLogin(params: LoginStartParams): Promise<LoginStartResponse> {
    return this.rpc.request("account/login/start", params);
  }

  logout(): Promise<unknown> {
    return this.rpc.request("account/logout");
  }

  async listModels(): Promise<ModelListResponse["data"]> {
    const all: ModelListResponse["data"] = [];
    let cursor: string | null = null;
    do {
      const page: ModelListResponse = await this.rpc.request("model/list", { cursor, limit: 100 });
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return all;
  }

  async startThread(params: ThreadStartParams): Promise<{ threadId: string }> {
    const res = await this.rpc.request("thread/start", params);
    return { threadId: res.thread.id };
  }

  async resumeThread(params: ThreadResumeParams): Promise<void> {
    await this.rpc.request("thread/resume", { excludeTurns: true, ...params });
  }

  /** Codex threads this app-server has in memory. */
  async listLoadedThreads(): Promise<string[]> {
    const all: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: string[]; nextCursor: string | null } = await this.rpc.request("thread/loaded/list", { cursor, limit: 200 });
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return all;
  }

  /** "active" while a turn runs; "idle", "notLoaded" or "systemError" otherwise. */
  async threadStatus(threadId: string): Promise<string> {
    const res: { thread: { status?: { type: string } } } = await this.rpc.request("thread/read", { threadId, includeTurns: false });
    return res.thread.status?.type ?? "notLoaded";
  }

  /**
   * The thread's latest turns, oldest first. Turn history also reveals a turn accepted while
   * the hub was restarting. Pages back until `until` (a turn id) is included, or `maxPages` ran out.
   *
   * Codex keeps no history for a thread that never started a turn: both `thread/turns/list` and
   * `thread/read` with turns answer "list_turns is not supported yet" (-32601). That means no turns.
   * Full-history `thread/read` is deprecated for paginated threads, so it is only the fallback for a
   * Codex too old to know `thread/turns/list`.
   */
  async readTurns(threadId: string, until: string | null = null, maxPages = 10): Promise<TurnWithItems[]> {
    const newestFirst: TurnWithItems[] = [];
    let cursor: string | null = null;
    try {
      for (let page = 0; page < maxPages; page++) {
        const res: { data: TurnWithItems[]; nextCursor: string | null } = await this.rpc.request("thread/turns/list", {
          threadId, cursor, limit: TURN_PAGE, sortDirection: "desc", itemsView: "full",
        });
        newestFirst.push(...res.data);
        cursor = res.nextCursor;
        if (!cursor || !until || res.data.some((t) => t.id === until)) break;
      }
    } catch (err) {
      if (noHistoryYet(err)) return [];
      if (!(err instanceof RpcRequestError) || err.error.code !== -32600) throw err;
      try {
        const res = await this.rpc.request("thread/read", { threadId, includeTurns: true });
        return res.thread.turns ?? [];
      } catch (e) {
        if (noHistoryYet(e)) return [];
        throw e;
      }
    }
    return newestFirst.reverse();
  }

  async startTurn(params: TurnStartParams): Promise<Turn> {
    const res = await this.rpc.request("turn/start", params);
    return res.turn;
  }

  steerTurn(params: TurnSteerParams): Promise<unknown> {
    return this.rpc.request("turn/steer", params);
  }

  interruptTurn(threadId: string, turnId: string): Promise<unknown> {
    return this.rpc.request("turn/interrupt", { threadId, turnId });
  }

  /** Sets (or with null, removes) one key of the PC's config.toml, e.g. `mcp_servers.<name>`. */
  writeConfig(keyPath: string, value: unknown): Promise<unknown> {
    return this.rpc.request("config/value/write", { keyPath, value, mergeStrategy: "replace" });
  }

  /** Re-reads MCP servers from config.toml into running threads too. */
  reloadMcp(): Promise<unknown> {
    return this.rpc.request("config/mcpServer/reload", {});
  }

  async listMcpStatus(): Promise<McpServerStatus[]> {
    const all: McpServerStatus[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: McpServerStatus[]; nextCursor: string | null } = await this.rpc.request("mcpServerStatus/list", { cursor, detail: "toolsAndAuthOnly" });
      all.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return all;
  }

  /** Starts an MCP server's OAuth sign-in; the page opens in a browser on that PC. */
  mcpLogin(name: string): Promise<{ authorizationUrl: string }> {
    return this.rpc.request("mcpServer/oauth/login", { name });
  }
}
