import { Credits, sendWs, unchunk, WsReader } from "../../../../packages/core/src/phone/framing.ts";
import { CHUNK_BYTES, encode64, isTunnelPath, randomId, SLOW_LIMIT, type Frame } from "../../../../packages/core/src/phone/protocol.ts";
import { t } from "../i18n/index.ts";
import { activeLink, isRemote, type PhoneLink } from "./link.ts";

export interface AppSocket {
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  send(text: string): void;
  close(): void;
}

export const openAppSocket = (): AppSocket => isRemote
  ? new PhoneSocket(activeLink())
  : new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);

function scopePrefix(pcId: string) { return `${import.meta.env.BASE_URL}_tunnel/${pcId}`; }

export function tunnelUrl(url: string) {
  const link = isRemote ? activeLink() : undefined;
  return link && isTunnelPath(url) ? scopePrefix(link.pair.pcId) + url : url;
}

export function appFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!isRemote) return fetch(input, init);
  const link = activeLink();
  const url = new URL(input, location.href);
  const prefix = link && scopePrefix(link.pair.pcId);
  const candidate = url.pathname + url.search;
  const path = prefix && candidate.startsWith(prefix + "/") ? candidate.slice(prefix.length) : candidate;
  return link && url.origin === location.origin && isTunnelPath(path)
    ? fetchPhone(link, path, init)
    : fetch(input, init);
}

class PhoneSocket implements AppSocket {
  readyState: number = WebSocket.CONNECTING;
  onopen: AppSocket["onopen"] = null;
  onclose: AppSocket["onclose"] = null;
  onmessage: AppSocket["onmessage"] = null;
  private readonly id = randomId();
  private readonly reader = new WsReader();
  private readonly abort = new AbortController();
  private sendQueue = Promise.resolve();
  private unsubscribe?: () => void;
  private unlisten?: () => void;
  private mode?: "direct" | "slow";

  constructor(private readonly link?: PhoneLink) {
    const update = () => {
      if (this.readyState === WebSocket.CLOSED) return;
      if (this.mode) {
        if (this.mode !== link?.state) this.close(false);
      } else if (link?.state === "direct" || link?.state === "slow") {
        this.mode = link.state;
        void link.send({ t: "ws-open", id: this.id }).catch(() => this.close(false));
      }
    };
    if (link) {
      this.unsubscribe = link.subscribe(update);
      this.unlisten = link.listen((frame) => {
        if (!("id" in frame) || frame.id !== this.id) return;
        if (frame.t === "ws-ready" && this.readyState === WebSocket.CONNECTING) {
          this.readyState = WebSocket.OPEN;
          this.onopen?.(new Event("open"));
        } else if (frame.t === "ws" && this.readyState === WebSocket.OPEN) {
          try {
            const message = this.reader.push(frame);
            if (message !== undefined) this.onmessage?.(new MessageEvent("message", { data: message }));
          } catch { this.close(); }
        } else if (frame.t === "ws-close") this.close(false);
      });
    }
    queueMicrotask(update);
  }

  send(text: string) {
    if (!this.link || this.readyState !== WebSocket.OPEN) return;
    if (/^\{"type":"(?:noticeFocus|systemLanguage)"/.test(text)) return;
    if (this.mode === "slow" && inlineTooLarge(text)) {
      let clientId: string | undefined;
      try { clientId = (JSON.parse(text) as { clientId?: string }).clientId; } catch { /* invalid command */ }
      const message = t("phone.direct_only");
      queueMicrotask(() => this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(
        clientId ? { type: "sendFailed", clientId, message } : { type: "error", message },
      ) })));
      return;
    }
    this.sendQueue = this.sendQueue.then(() => sendWs((frame) => this.link!.send(frame), this.id, text, this.abort.signal)).catch(() => this.close(false));
  }

  close(tellPeer = true) {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.abort.abort();
    this.unsubscribe?.();
    this.unlisten?.();
    if (tellPeer && this.mode) void this.link?.send({ t: "ws-close", id: this.id }).catch(() => {});
    this.onclose?.(new CloseEvent("close"));
  }
}

function inlineTooLarge(text: string): boolean {
  if (new TextEncoder().encode(text).length > 780 * 1024) return true;
  try {
    const cmd = JSON.parse(text) as { uploads?: { data: string }[] };
    return !!cmd.uploads?.some((upload) => upload.data.length * 3 / 4 - (upload.data.match(/=+$/)?.[0].length ?? 0) > SLOW_LIMIT);
  } catch { return false; }
}

export function fetchPhone(link: PhoneLink, path: string, init?: RequestInit): Promise<Response> {
  if (!link.ready) return Promise.reject(new Error(t("phone.off")));
  const request = new Request(new URL(path, location.origin), init);
  const slow = link.state === "slow";
  const id = randomId();
  const stop = new AbortController();
  const credits = new Credits();
  let output: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) { output = controller; },
    pull() { if (!slow) void link.send({ t: "credit", id }).catch(fail); },
    cancel() { close(true); },
  });
  let settle!: (res: Response) => void;
  let reject!: (reason: unknown) => void;
  let headersArrived = false;
  const promise = new Promise<Response>((resolve, fail) => { settle = resolve; reject = fail; });
  let timer: ReturnType<typeof setTimeout>;
  const renew = () => { clearTimeout(timer); timer = setTimeout(() => fail(new Error(t("phone.off"))), 120_000); };
  renew();
  const unlisten = link.listen((frame) => {
    if (!("id" in frame) || frame.id !== id) return;
    renew();
    try {
      if (frame.t === "credit") credits.add();
      else if (frame.t === "response" && !headersArrived) {
        const noBody = request.method === "HEAD" || [204, 205, 304].includes(frame.status);
        const response = new Response(noBody ? null : stream, { status: frame.status, headers: frame.headers });
        headersArrived = true;
        settle(response);
      } else if (frame.t === "chunk") output.enqueue(unchunk(frame.data));
      else if (frame.t === "end") { output.close(); close(); }
      else if (frame.t === "cancel") fail(new Error(t("phone.off")));
    } catch (error) { fail(error); }
  });
  const unsubscribe = link.subscribe(() => {
    if (link.state !== (slow ? "slow" : "direct")) fail(new Error(t("phone.off")));
  });
  const cancelled = () => fail(request.signal.reason);
  request.signal.addEventListener("abort", cancelled, { once: true });
  function close(tellPeer = false) {
    if (stop.signal.aborted) return;
    stop.abort();
    clearTimeout(timer);
    unlisten();
    unsubscribe();
    request.signal.removeEventListener("abort", cancelled);
    if (tellPeer) void link.send({ t: "cancel", id }).catch(() => {});
  }
  function fail(error: unknown) {
    if (stop.signal.aborted) return;
    close(true);
    if (headersArrived) output.error(error);
    else reject(error);
  }
  void (async () => {
    request.signal.throwIfAborted();
    await link.send({ t: "request", id, method: request.method, path, headers: [...request.headers.entries()] });
    if (request.body && !slow) {
      const reader = request.body.getReader();
      stop.signal.addEventListener("abort", () => { void reader.cancel().catch(() => {}); }, { once: true });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (let i = 0; i < value.length; i += CHUNK_BYTES) {
            await credits.take(stop.signal);
            await link.send({ t: "chunk", id, data: encode64(value.subarray(i, i + CHUNK_BYTES)) });
          }
        }
      } finally { reader.releaseLock(); }
      if (!stop.signal.aborted) await link.send({ t: "end", id });
    }
  })().catch(fail);
  return promise;
}

export function installWorkerRelay() {
  navigator.serviceWorker?.addEventListener("message", (event) => {
    const message = event.data as { type?: string; pcId?: string; path?: string; method?: string; headers?: [string, string][] };
    const port = event.ports[0];
    const link = activeLink();
    if (message.type !== "phone-fetch" || !port) return;
    if (!link?.ready || (message.pcId && message.pcId !== link.pair.pcId)) { port.postMessage({ type: "unavailable" }); return; }
    if (!message.path || !isTunnelPath(message.path) || !["GET", "HEAD"].includes(message.method ?? "")) {
      port.postMessage({ type: "error" }); return;
    }
    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    port.onmessage = (e) => {
      if (e.data === "cancel") { abort.abort(); port.close(); }
      if (e.data === "pull" && reader) void reader.read().then(({ done, value }) => {
        if (done) { port.postMessage({ type: "end" }); port.close(); }
        else port.postMessage({ type: "chunk", value });
      }, () => { port.postMessage({ type: "error" }); port.close(); });
    };
    void fetchPhone(link, message.path, { method: message.method, headers: message.headers, signal: abort.signal }).then((response) => {
      reader = response.body?.getReader();
      port.postMessage({ type: "response", status: response.status, headers: [...response.headers], body: !!reader });
      if (!reader) port.close();
    }, () => { port.postMessage({ type: "error" }); port.close(); });
  });
}
