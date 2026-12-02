import type { IceTimeline, PcIceReport, PhoneIceReport } from "./ice-diagnostics.ts";

export const PHONE_PROTO = 1;
export const SIGNAL_REPO = "youhaness-signal";
export const DEFAULT_PWA = "https://magister1318.github.io/youhaides/";
export const STUN = ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] as const;
export const CHUNK_BYTES = 12 * 1024;
export const SLOW_LIMIT = 512 * 1024;
export const MAX_SIGNAL_AGE = 120_000;
export const DIRECT_ANSWER_WAIT_MS = 45_000;
export const DIRECT_ICE_MS = 30_000;

export interface Pairing {
  v: 1;
  repo: string;
  token: string;
  pcId: string;
  pcName: string;
  deviceId: string;
  key: string;
  stun: readonly string[];
}

export type Connection = "direct" | "slow";
export type Result = "direct-host" | "direct-srflx" | "direct-ipv6" | "direct-mapped" | "slow" | "failed";
export interface DirectAttempt {
  mappedCandidate: boolean;
  answerReceivedMs?: number;
  pcIce: IceTimeline;
  pc?: PcIceReport;
  phone?: PhoneIceReport;
}
export interface Attempt {
  at: number;
  deviceId: string;
  result: Result;
  setupMs?: number;
  firstScreenMs?: number;
  directMs?: number;
  session?: string;
  local?: string;
  remote?: string;
  network?: string;
  directAttempts?: DirectAttempt[];
}

export type Frame =
  | { t: "hello"; proto: number; version: string; vapid?: string }
  | { t: "visibility"; visible: boolean }
  | { t: "screen"; firstScreenMs: number; directMs?: number; mapped?: boolean; remote?: { address: string; port: number } }
  | { t: "answer-received"; offerId: string; ms: number }
  | { t: "direct-diagnostics"; offerId: string; report: PhoneIceReport }
  | { t: "direct-candidate"; offerId: string; candidate: string; mid: string }
  | { t: "retired" }
  | { t: "ping" | "pong"; stamp: number }
  | { t: "push"; subscription: unknown }
  | { t: "credential"; token: string }
  | { t: "update" }
  | { t: "request"; id: string; method: string; path: string; headers: [string, string][] }
  | { t: "response"; id: string; status: number; headers: [string, string][] }
  | { t: "chunk"; id: string; data: string }
  | { t: "credit"; id: string }
  | { t: "end" | "cancel"; id: string }
  | { t: "ws-open"; id: string; resume?: boolean }
  | { t: "ws-ready" | "ws-close"; id: string }
  | { t: "ws"; id: string; data: string; last: boolean };

export interface PhoneInstall {
  id: string;
  platform: "iPhone" | "iPad" | "Android" | "Youhaness";
  browser: "Safari" | "Chrome" | "Firefox" | "Edge" | "Samsung Internet" | "Browser";
  standalone: boolean;
}
export interface Offer {
  sdp: string; name: string; started: number; network?: string; proto: number; session: string; forceSlow?: boolean;
  install?: PhoneInstall;
  setup?: { visible: boolean; socket: string; version: string };
}
export interface Answer { sdp?: string; offerId: string; proto: number; version: string; parallel?: boolean }
export interface Batch { frames: Frame[]; session: string; ack: number; start: number; restart?: boolean; retired?: boolean; budgetLimited?: boolean; more?: boolean }
export interface Presence { visible: boolean; session: string; ack: number }
export interface Signals { offer: Offer; answer: Answer; up: Batch; down: Batch; presence: Presence }
export type SignalType = keyof Signals;
export type Direction = "pc" | "phone";
export interface Signal<K extends SignalType> { type: K; id: string; ts: number; seq: number; value: Signals[K] }
interface Envelope { v: 1; iv: string; ct: string }

const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export const encodeText = (value: string) => utf8.encode(value);
export const decodeText = (bytes: Uint8Array<ArrayBuffer>) => decoder.decode(bytes);
export function encode64(bytes: Uint8Array): string {
  let result = "";
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
}
export function decode64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}
export const base64url = (bytes: Uint8Array) => encode64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
export const fromBase64url = (value: string) => decode64(value.replaceAll("-", "+").replaceAll("_", "/"));
export const randomId = () => base64url(crypto.getRandomValues(new Uint8Array(16)));
export const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{22}$/.test(id);
export const validToken = (token: unknown): token is string => typeof token === "string" && /^[\w-]{16,512}$/.test(token);
export const validRepo = (repo: unknown): repo is string => typeof repo === "string" && /^[a-z\d](?:[a-z\d-]{0,38})\/youhaness-signal$/i.test(repo);

export function parsePairing(value: string): Pairing {
  if (value.length > 4096) throw new Error("pair");
  const p = JSON.parse(decodeText(fromBase64url(value))) as Pairing;
  if (p?.v !== 1 || !validRepo(p.repo) || !validToken(p.token) || !validId(p.pcId) || !validId(p.deviceId)
    || typeof p.pcName !== "string" || !p.pcName || p.pcName.length > 100
    || typeof p.key !== "string" || !/^[\w-]{43}$/.test(p.key)
    || !Array.isArray(p.stun) || JSON.stringify(p.stun) !== JSON.stringify(STUN)) throw new Error("pair");
  return p;
}

export const branchFor = (deviceId: string) => `d-${deviceId}`;
export const signalFile = (pcId: string, deviceId: string, type: SignalType) =>
  `${pcId}/${deviceId}/${type}.json`;

export class Cipher {
  private readonly key: Promise<CryptoKey>;
  constructor(key: string, private readonly deviceId: string) {
    this.key = crypto.subtle.importKey("raw", fromBase64url(key), "AES-GCM", false, ["encrypt", "decrypt"]);
  }
  private params(direction: Direction, type: SignalType, iv: Uint8Array<ArrayBuffer>) {
    return { name: "AES-GCM", iv, additionalData: utf8.encode(`${this.deviceId}:${direction}:${type}`) };
  }
  async seal<K extends SignalType>(direction: Direction, message: Signal<K>): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(this.params(direction, message.type, iv), await this.key, utf8.encode(JSON.stringify(message)));
    return JSON.stringify({ v: 1, iv: base64url(iv), ct: base64url(new Uint8Array(ct)) } satisfies Envelope);
  }
  async open<K extends SignalType>(direction: Direction, type: K, body: string, now = Date.now()): Promise<Signal<K> | undefined> {
    try {
      const box = JSON.parse(body) as Envelope;
      if (box.v !== 1 || !/^[\w-]{16}$/.test(box.iv) || typeof box.ct !== "string") return;
      const bytes = await crypto.subtle.decrypt(this.params(direction, type, fromBase64url(box.iv)), await this.key, fromBase64url(box.ct));
      const msg = JSON.parse(decoder.decode(bytes)) as Signal<K>;
      if (msg.type !== type || !validId(msg.id) || !Number.isSafeInteger(msg.seq) || msg.seq < 1 || !Number.isSafeInteger(msg.ts)
        || msg.ts > now + MAX_SIGNAL_AGE || !msg.value || typeof msg.value !== "object") return;
      if ((type === "offer" || type === "answer") && msg.ts < now - MAX_SIGNAL_AGE) return;
      return msg;
    } catch { return; }
  }
}

export function makeSignal<K extends SignalType>(type: K, value: Signals[K], seq: number): Signal<K> {
  return { type, value, seq, id: randomId(), ts: Date.now() };
}

/** Persist the cursor after accepting a message, including across peer recreation. */
export function freshSignal(msg: Pick<Signal<SignalType>, "id" | "seq">, cursor?: { seq: number; id: string }): boolean {
  return !cursor || (msg.seq > cursor.seq && msg.id !== cursor.id);
}

export const isTunnelPath = (path: string) =>
  /^\/(?:api|ws|files|thread-files|shared-files|health)(?:[/?]|$)/.test(path);

export function combineSignals(...signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const combined = new AbortController();
  const abort = (event: Event) => {
    for (const signal of signals) signal.removeEventListener("abort", abort);
    combined.abort((event.target as AbortSignal).reason);
  };
  for (const signal of signals) {
    if (signal.aborted) {
      for (const previous of signals) previous.removeEventListener("abort", abort);
      combined.abort(signal.reason);
      break;
    }
    signal.addEventListener("abort", abort, { once: true });
  }
  return combined.signal;
}

export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}
