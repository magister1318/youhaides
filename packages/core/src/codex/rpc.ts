import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";

export type RequestId = number | string;

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

/** A request the server sends to us (approvals, dynamic tool calls, ...). */
export interface IncomingRequest {
  id: RequestId;
  method: string;
  params: any;
}

export interface IncomingNotification {
  method: string;
  params: any;
}

export class RpcRequestError extends Error {
  constructor(
    readonly method: string,
    readonly error: RpcError,
  ) {
    super(`${method} failed: ${error.message} (${error.code})`);
  }
}

type Pending = { method: string; params: unknown; resolve: (v: any) => void; reject: (e: Error) => void };

/**
 * JSON-RPC 2.0 peer over any message transport: give it outgoing messages through `send`
 * and feed incoming ones to `receive`. Codex app-server speaks this over stdio.
 *
 * Emits:
 *  - "notification" (IncomingNotification)
 *  - "request" (IncomingRequest) — answer with `respond` or `respondError`
 *  - "close"
 */
export class JsonRpcPeer extends EventEmitter {
  private nextId = 1;
  private pending = new Map<RequestId, Pending>();
  protected closed = false;

  /** `timeoutMs`: fail requests that get no answer, for transports that can drop messages. */
  constructor(
    private readonly send: (msg: object) => void,
    private readonly timeoutMs = 0,
  ) {
    super();
  }

  request<T = any>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`connection closed (${method})`));
    const id = this.nextId++;
    const timeoutMs = opts?.timeoutMs ?? this.timeoutMs;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = <A>(f: (a: A) => void) => (a: A) => {
        if (timer) clearTimeout(timer);
        f(a);
      };
      this.pending.set(id, { method, params, resolve: done(resolve), reject: done(reject) });
      if (timeoutMs) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${method}: no answer in ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: RequestId, result: unknown): void {
    this.write({ id, result });
  }

  respondError(id: RequestId, error: RpcError): void {
    this.write({ id, error });
  }

  private write(msg: object): void {
    if (!this.closed) this.send(msg);
  }

  /** Handle one incoming message (already parsed). */
  receive(msg: any): void {
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new RpcRequestError(p.method, msg.error));
      else p.resolve(msg.result);
    } else if (msg.id !== undefined) {
      this.emit("request", { id: msg.id, method: msg.method, params: msg.params } satisfies IncomingRequest);
    } else if (msg.method) {
      this.emit("notification", { method: msg.method, params: msg.params } satisfies IncomingNotification);
    }
  }

  /**
   * Send every request still waiting for an answer again, e.g. to a restarted server that never
   * saw them. Answers to the first sending, if any arrive, are matched the same way.
   */
  resendPending(): void {
    for (const [id, p] of this.pending) this.write({ id, method: p.method, params: p.params });
  }

  /** Fail every request still waiting for an answer, e.g. because the other side restarted. */
  failPending(reason: string): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const p of pending) p.reject(new Error(`${reason} (${p.method})`));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failPending("connection closed");
    this.emit("close");
  }
}

/** Newline-delimited JSON-RPC over a pair of streams, as spoken by `codex app-server` and `agy acp`. */
export class JsonRpcConnection extends JsonRpcPeer {
  private buffer = "";

  constructor(input: Readable, output: Writable, opts?: { jsonrpc?: boolean }) {
    // A peer that already exited must not crash this process with an uncaught EPIPE.
    super((msg) => {
      if (output.writable && !output.destroyed) {
        const wire = opts?.jsonrpc ? { jsonrpc: "2.0", ...msg } : msg;
        output.write(JSON.stringify(wire) + "\n");
      }
    });
    output.on("error", () => {});
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => this.onData(chunk));
    input.on("close", () => this.close());
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      try {
        this.receive(JSON.parse(line));
      } catch {
        this.emit("parseError", line);
      }
    }
  }
}
