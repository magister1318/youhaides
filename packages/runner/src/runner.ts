import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { CodexAppServer } from "../../core/src/codex/appServer.ts";
import type { CodexClient } from "../../core/src/codex/client.ts";
import { JsonRpcPeer, type IncomingNotification, type IncomingRequest } from "../../core/src/codex/rpc.ts";
import { isHostCall, serveHost, type Host } from "../../core/src/host.ts";

/** Messages kept for the hub while the connection is down. */
const BUFFER_LIMIT = 5000;

export interface RunnerOptions {
  hub: string;
  token: string;
  name: string;
  codex: CodexAppServer;
  host: Host;
  /** The desktop app that started this runner, if one did. */
  appVersion?: string;
}

/**
 * Bridges the hub to this PC: Codex JSON-RPC both ways between the hub and the local
 * app-server, and `ade/*` host calls (folders, git, files) answered here. Reconnects on its own,
 * keeping what it could not send yet; the instance id tells the hub whether this is still the
 * same app-server, so running turns survive a dropped connection.
 *
 * Emits "status" ("connected" | "disconnected"), "error" (Error), "unauthorized", and "replaced".
 */
export class Runner extends EventEmitter {
  readonly instance = randomUUID();
  private ws: WebSocket | null = null;
  private buffer: string[] = [];
  private peer: JsonRpcPeer;
  private stopped = false;
  private backoff = 1000;
  private pingTimer?: NodeJS.Timeout;
  private hubInstance: string | null = null;

  constructor(private readonly opts: RunnerOptions) {
    super();
    this.peer = new JsonRpcPeer((msg) => this.send(JSON.stringify(msg)));
    bridge(this.peer, opts.codex, opts.host);
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.pingTimer);
    this.ws?.close();
  }

  private send(s: string): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(s);
      return;
    }
    this.buffer.push(s);
    if (this.buffer.length > BUFFER_LIMIT) this.buffer.shift();
  }

  private connect(): void {
    if (this.stopped) return;
    const url = this.opts.hub.replace(/^http/, "ws").replace(/\/$/, "") + "/runner";
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${this.opts.token}` }, maxPayload: 64 * 1024 * 1024 });
    this.ws = ws;
    ws.on("open", () => {
      this.backoff = 1000;
      ws.send(JSON.stringify({ hello: { instance: this.instance, version: this.opts.codex.version, name: this.opts.name, app: this.opts.appVersion ?? null } }));
      for (const s of this.buffer.splice(0)) ws.send(s);
      clearInterval(this.pingTimer);
      // Idle sockets through Cloudflare close after about 100 seconds.
      this.pingTimer = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('{"ping":1}'), 30_000);
      this.emit("status", "connected");
    });
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.welcome) {
          // A restarted hub never saw what Codex asked it (approvals, tool calls); ask it again,
          // so the turn carries on instead of failing.
          if (this.hubInstance && this.hubInstance !== msg.welcome.instance) this.peer.resendPending();
          this.hubInstance = msg.welcome.instance;
          return;
        }
        this.peer.receive(msg);
      } catch (err) {
        this.emit("error", err);
      }
    });
    ws.on("unexpected-response", (_req, res) => {
      if (res.statusCode === 401) {
        this.stopped = true;
        this.emit("unauthorized");
      }
    });
    ws.on("error", (err) => this.emit("error", err));
    ws.on("close", (code) => {
      if (this.ws === ws) this.ws = null;
      clearInterval(this.pingTimer);
      this.emit("status", "disconnected");
      if (code === 4001) {
        this.stopped = true;
        this.emit("unauthorized");
      } else if (code === 4000) {
        // Another runner with this PC's token connected (e.g. the desktop app); leave it to that one.
        this.stopped = true;
        this.emit("replaced");
      }
      if (this.stopped) return;
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
    });
  }
}

/**
 * Wires a hub peer to this PC: the hub's requests go to Codex or the host, Codex's requests
 * and notifications go to the hub.
 */
export function bridge(hub: JsonRpcPeer, codex: CodexClient, host: Host): void {
  const local = codex.rpc;
  const fail = (err: any) => err?.error ?? { code: -32000, message: err instanceof Error ? err.message : String(err) };
  hub.on("request", async (r: IncomingRequest) => {
    try {
      const result = isHostCall(r.method) ? await serveHost(host, r.method, r.params) : await local.request(r.method, r.params);
      hub.respond(r.id, result ?? null);
    } catch (err) {
      hub.respondError(r.id, fail(err));
    }
  });
  hub.on("notification", (n: IncomingNotification) => local.notify(n.method, n.params));
  codex.on("notification", (n: IncomingNotification) => hub.notify(n.method, n.params));
  codex.on("request", async (r: IncomingRequest) => {
    try {
      local.respond(r.id, await hub.request(r.method, r.params));
    } catch (err) {
      local.respondError(r.id, fail(err));
    }
  });
}

/**
 * Asks the hub to add this PC. Resolves with a token once the person types the shown code
 * into the app; a code that expires is replaced by a new one.
 */
export async function pair(hub: string, name: string, show: (code: string, minutes: number) => void): Promise<{ runnerId: string; token: string }> {
  const base = hub.replace(/\/$/, "");
  for (;;) {
    let started: { pairId: string; code: string; expiresInMinutes: number };
    try {
      const res = await fetch(`${base}/api/pair/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      started = (await res.json()) as typeof started;
    } catch (err) {
      // The network may not be up yet (e.g. right after sign-in); keep trying.
      console.error(`허브(${base})에 연결할 수 없어 10초 뒤 다시 시도합니다: ${err instanceof Error ? err.message : err}`);
      await new Promise((r) => setTimeout(r, 10_000));
      continue;
    }
    const { pairId, code, expiresInMinutes } = started;
    show(code, expiresInMinutes);
    for (;;) {
      await new Promise((r) => setTimeout(r, 3000));
      const res = (await fetch(`${base}/api/pair/poll?pairId=${encodeURIComponent(pairId)}`)
        .then((r) => r.json())
        .catch(() => ({ status: "pending" }))) as { status: string; runnerId?: string; token?: string };
      if (res.status === "approved") return { runnerId: res.runnerId!, token: res.token! };
      if (res.status === "expired") break;
    }
  }
}
