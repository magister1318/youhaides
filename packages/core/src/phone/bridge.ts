import { request, type ClientRequest, type IncomingMessage } from "node:http";
import { once } from "node:events";
import type { DataChannel, PeerConnection } from "node-datachannel";
import type { Orchestrator } from "../orchestrator.ts";
import { handleCommand } from "../commands.ts";
import { t } from "../i18n.ts";
import type { UiCommand, UiEvent } from "../types.ts";
import { Credits, FrameWriter, parseFrame, sendWs, unchunk, WsReader, type SendFrame } from "./framing.ts";
import { rtcNative } from "./ice-port.ts";
import { CHUNK_BYTES, encode64, PHONE_PROTO, SLOW_LIMIT, STUN, validId, wait, type Frame } from "./protocol.ts";

const desktopCommands = new Set(["pickFolder", "diagnose", "login", "finishLogin", "mcpLogin", "noticeFocus", "testNotification", "systemLanguage"]);
const requestHeaders = new Set(["accept", "content-type", "range", "if-none-match"]);
const responseHeaders = new Set(["accept-ranges", "cache-control", "content-disposition", "content-length", "content-range",
  "content-security-policy", "content-type", "etag", "x-content-type-options"]);

export function allowedRequest(method: string, path: string): boolean {
  if (typeof path !== "string" || path.length > 4096 || !path.startsWith("/") || path.startsWith("//") || /[\r\n\\#]/.test(path)) return false;
  const pathname = path.split("?")[0]!;
  // Exact API routes and file handlers only. Reject encoded separators and dot segments.
  if (pathname === "/api/uploads") return method === "POST";
  if (/^\/api\/uploads\/[\w-]+$/.test(pathname)) return method === "PUT";
  if (pathname === "/api/backup/messages") return method === "GET";
  if (method !== "GET" && method !== "HEAD") return false;
  return pathname === "/health" || /^\/(?:files|thread-files|shared-files)\/[\w-]+\//.test(pathname);
}

type StreamRequest = {
  req: ClientRequest; abort: AbortController; credits: Credits; received: number; finished: boolean;
};

export class TunnelBridge {
  readonly viewedThreads = new Set<string>();
  private readonly abort = new AbortController();
  private readonly requests = new Map<string, StreamRequest>();
  private socket?: string;
  private readonly reader = new WsReader();
  private wsOutput = Promise.resolve();
  private wsInput = Promise.resolve();
  private pending = 0;
  private hello = false;
  private upToDate = false;

  constructor(private readonly options: {
    orch: Orchestrator; port: number; token: string; send: SendFrame; slow: boolean; version: string; vapid?: string;
    onVisible: (visible: boolean) => void; onPush: (subscription: unknown) => void;
    onScreen?: (frame: Extract<Frame, { t: "screen" }>) => void;
    onAnswerReceived?: (frame: Extract<Frame, { t: "answer-received" }>) => void;
    onDirectDiagnostics?: (frame: Extract<Frame, { t: "direct-diagnostics" }>) => void;
    onDirectCandidate?: (frame: Extract<Frame, { t: "direct-candidate" }>) => void;
    resumeThreads?: () => ReadonlySet<string> | undefined;
  }) {}

  readonly receive = (frame: Frame) => {
    if (this.abort.signal.aborted) return;
    if (frame.t === "hello") {
      this.hello = true;
      this.upToDate = frame.proto === PHONE_PROTO;
      this.post({ t: "hello", proto: PHONE_PROTO, version: this.options.version, vapid: this.options.vapid });
      return;
    }
    if (!this.hello) return;
    if (frame.t === "update") {
      void handleCommand(this.options.orch, { type: "updateApp", runnerId: "local" }, () => {}).catch(() => {});
      return;
    }
    if (!this.upToDate) return;
    if (frame.t === "screen") return this.options.onScreen?.(frame);
    if (frame.t === "answer-received") return this.options.onAnswerReceived?.(frame);
    if (frame.t === "direct-diagnostics") return this.options.onDirectDiagnostics?.(frame);
    if (frame.t === "direct-candidate") return this.options.onDirectCandidate?.(frame);
    if (frame.t === "ping" && !this.options.slow) { this.post({ t: "pong", stamp: frame.stamp }); return; }
    if (frame.t === "visibility") return this.options.onVisible(frame.visible === true);
    if (frame.t === "push") return this.options.onPush(frame.subscription);
    if (!("id" in frame) || !validId(frame.id)) return;
    if (frame.t === "request") return this.open(frame);
    if (frame.t === "credit") return this.requests.get(frame.id)?.credits.add();
    if (frame.t === "chunk" || frame.t === "cancel" || frame.t === "end") return this.body(frame);
    if (frame.t === "ws-open") {
      this.socket = frame.id;
      this.reader.clear();
      this.post({ t: "ws-ready", id: frame.id });
      this.snapshot(frame.resume === true);
      if (!this.options.slow) {
        this.options.orch.off("event", this.event);
        this.options.orch.on("event", this.event);
      }
    } else if (this.socket === frame.id && frame.t === "ws-close") {
      this.socket = undefined;
      this.options.orch.off("event", this.event);
    } else if (this.socket === frame.id && frame.t === "ws") {
      try {
        const text = this.reader.push(frame, this.options.slow ? 780 * 1024 : undefined);
        if (text !== undefined) {
          const cmd = JSON.parse(text) as UiCommand;
          if (cmd?.type === "loadHistory" && this.viewedThreads.size < 32) this.viewedThreads.add(cmd.threadId);
          if (cmd?.type === "noticeFocus" || cmd?.type === "systemLanguage") return;
          if (desktopCommands.has(cmd?.type)) return this.event({ type: "error", message: t("phone.pc_only") });
          // A held turn or approval does not block a subsequent steering instruction.
          if (this.pending >= 32) return this.event({ type: "error", message: t("phone.busy") });
          this.pending++;
          const task = this.wsInput.then(() => {
            if (this.abort.signal.aborted) return;
            void handleCommand(this.options.orch, cmd, this.event)
              .catch(() => this.event({ type: "error", message: t("phone.command_failed") }))
              .finally(() => this.pending--);
          });
          this.wsInput = task.catch(() => {});
        }
      } catch { this.reader.clear(); this.event({ type: "error", message: t("phone.command_failed") }); }
    }
  };

  snapshot(resume = false) {
    const { orch } = this.options;
    const snapshot = orch.snapshot();
    if (resume) {
      const viewed = this.options.resumeThreads?.();
      const ids = new Set(snapshot.messages.map((message) => message.id));
      for (const thread of snapshot.threads) {
        if (!thread.activeTurnId && !viewed?.has(thread.id)) continue;
        for (const message of orch.history(thread.id, undefined, 50).messages) {
          if (!ids.has(message.id)) { ids.add(message.id); snapshot.messages.push(message); }
        }
      }
    }
    this.event({ type: "snapshot", snapshot });
  }
  idle() { return this.wsOutput; }
  publish(event: UiEvent) { this.event(event); }

  close() {
    this.abort.abort();
    this.options.orch.off("event", this.event);
    for (const r of this.requests.values()) r.abort.abort();
    this.requests.clear();
  }

  private readonly event = (event: UiEvent) => {
    const id = this.socket;
    if (!id || event.type === "desktopNotice") return;
    const text = JSON.stringify(event);
    this.wsOutput = this.wsOutput.then(() => sendWs(this.options.send, id, text, this.abort.signal)).catch(() => {});
  };

  private post(frame: Frame) { void this.options.send(frame).catch(() => {}); }

  private open(frame: Extract<Frame, { t: "request" }>) {
    const { id, method, path } = frame;
    if (this.requests.has(id)) return;
    if (!allowedRequest(method, path) || !Array.isArray(frame.headers) || this.requests.size >= 12) return this.reject(id, 403);
    if (this.options.slow && /^\/api\/uploads/.test(path)) return this.reject(id, 413);
    const headers: Record<string, string> = { authorization: `Bearer ${this.options.token}` };
    try {
      for (const [name, value] of frame.headers.slice(0, 32)) {
        if (requestHeaders.has(name) && typeof value === "string" && value.length < 4096) {
          headers[name] = value;
        }
      }
      const abort = new AbortController();
      const req = request({ hostname: "127.0.0.1", port: this.options.port, path, method, headers,
        signal: abort.signal });
      req.setTimeout(120_000, () => req.destroy());
      const entry = { req, abort, credits: new Credits(), received: 0, finished: false };
      this.requests.set(id, entry);
      req.on("error", () => {
        if (!entry.finished && !abort.signal.aborted) this.reject(id, 502);
        this.requests.delete(id);
      });
      req.once("response", (res) => {
        void this.respond(id, entry, res).catch(() => { if (!abort.signal.aborted) this.post({ t: "cancel", id }); })
          .finally(() => this.requests.delete(id));
      });
      if (method === "GET" || method === "HEAD") req.end();
      else this.post({ t: "credit", id });
    } catch { this.reject(id, 400); }
  }

  private body(frame: Extract<Frame, { t: "chunk" }> | { t: "cancel" | "end"; id: string }) {
    const entry = this.requests.get(frame.id);
    if (!entry) return;
    const { req, abort } = entry;
    if (frame.t === "cancel") { abort.abort(); return; }
    if (req.writableEnded) return;
    if (frame.t !== "chunk") { req.end(); return; }
    try {
      const bytes = unchunk(frame.data);
      entry.received += bytes.byteLength;
      if (entry.received > 12 * 1024 * 1024) { this.reject(frame.id, 413); abort.abort(); return; }
      req.write(bytes, (error) => { if (!error && !abort.signal.aborted) this.post({ t: "credit", id: frame.id }); });
    } catch { abort.abort(); this.reject(frame.id, 400); }
  }

  private async respond(id: string, entry: StreamRequest, res: IncomingMessage) {
    const { send, slow } = this.options;
    const status = res.statusCode ?? 502;
    const fullSize = Number(res.headers["content-range"]?.split("/").at(-1) ?? res.headers["content-length"]);
    if (slow && fullSize > SLOW_LIMIT) {
      res.destroy();
      return this.reject(id, 413);
    }
    entry.finished = true;
    const headers: [string, string][] = Object.entries(res.headers)
      .filter(([name, value]) => responseHeaders.has(name) && typeof value === "string")
      .map(([name, value]) => [name, String(value)]);
    await send({ t: "response", id, status, headers });
    let total = 0;
    for await (const packet of res) {
      const bytes = packet as Buffer;
      total += bytes.length;
      if (slow && total > SLOW_LIMIT) throw new Error("size");
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        entry.abort.signal.throwIfAborted();
        if (!slow) await entry.credits.take(entry.abort.signal);
        await send({ t: "chunk", id, data: encode64(bytes.subarray(offset, offset + CHUNK_BYTES)) });
      }
    }
    await send({ t: "end", id });
  }

  private reject(id: string, status: number) {
    const body = status === 413 ? Buffer.from(t("phone.direct_only")).toString("base64") : "";
    void (async () => {
      await this.options.send({ t: "response", id, status, headers: [["content-type", "text/plain; charset=utf-8"]] });
      if (body) await this.options.send({ t: "chunk", id, data: body });
      await this.options.send({ t: "end", id });
    })().catch(() => {});
  }
}

export async function answerRtc(sdp: string, onChannel: (channel: DataChannel, peer: PeerConnection) => void, signal: AbortSignal,
  options: { localTest?: boolean; testStun?: string; port?: number; onPeer?: (peer: PeerConnection) => void; onGatheringComplete?: () => void } = {}) {
  const native = await rtcNative();
  signal.throwIfAborted();
  const peer = new native.PeerConnection("Youhaness", {
    iceServers: options.localTest ? (options.testStun ? [options.testStun] : []) : [...STUN], maxMessageSize: 64 * 1024,
    ...(options.port ? { portRangeBegin: options.port, portRangeEnd: options.port, enableIceUdpMux: true } : {}),
  });
  const close = () => { try { peer.close(); } catch {} };
  signal.addEventListener("abort", close, { once: true });
  try {
    const gathering = new AbortController();
    options.onPeer?.(peer);
    peer.onGatheringStateChange((state) => {
      if (state === "complete") {
        gathering.abort();
        options.onGatheringComplete?.();
      }
    });
    peer.onDataChannel((channel) => {
      if (channel.getLabel() !== "app" || signal.aborted) channel.close();
      else onChannel(channel, peer);
    });
    peer.setRemoteDescription(sdp, "offer");
    if (peer.gatheringState() !== "complete") await wait(3000, AbortSignal.any([signal, gathering.signal])).catch(() => {});
    signal.throwIfAborted();
    const result = peer.localDescription()?.sdp;
    if (!result) throw new Error("sdp");
    return result;
  } catch (error) { close(); throw error; }
}

export function rtcWriter(channel: DataChannel, stop: AbortController, receive: (frame: Frame) => void) {
  channel.onClosed(() => stop.abort());
  channel.onError(() => stop.abort());
  channel.onMessage((body) => {
    const frame = parseFrame(body);
    if (frame) receive(frame);
  });
  const writer = new FrameWriter((body) => {
    if (!channel.isOpen()) throw new Error("channel closed");
    channel.sendMessage(body);
  }, () => channel.bufferedAmount(), stop.signal);
  return writer.send;
}
