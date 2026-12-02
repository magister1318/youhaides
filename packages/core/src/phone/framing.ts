import { CHUNK_BYTES, decode64, decodeText, encode64, encodeText, wait, type Frame } from "./protocol.ts";

export const MAX_FRAME = 20 * 1024;
const HIGH_WATER = 256 * 1024;
const MAX_WS = 200 * 1024 * 1024;
export type SendFrame = (frame: Frame) => Promise<void>;

export function parseFrame(raw: unknown): Frame | undefined {
  if (typeof raw !== "string" || raw.length > MAX_FRAME) return;
  try {
    const frame = JSON.parse(raw) as Frame;
    if (frame && typeof frame.t === "string") return frame;
  } catch { /* invalid frame */ }
}

export class FrameWriter {
  private previous: Promise<void> = Promise.resolve();
  constructor(private readonly write: (raw: string) => void, private readonly buffered: () => number,
    private readonly signal: AbortSignal) {}

  send: SendFrame = (frame) => {
    const raw = JSON.stringify(frame);
    if (encodeText(raw).byteLength > MAX_FRAME) return Promise.reject(new Error("frame size"));
    const task = this.previous.then(async () => {
      while (this.buffered() > HIGH_WATER) await wait(15, this.signal);
      this.signal.throwIfAborted();
      this.write(raw);
    });
    this.previous = task.catch(() => {});
    return task;
  };
}

export async function sendWs(send: SendFrame, id: string, text: string, signal?: AbortSignal) {
  const bytes = encodeText(text);
  for (let i = 0; i < bytes.length || i === 0; i += CHUNK_BYTES) {
    signal?.throwIfAborted();
    const part = bytes.subarray(i, i + CHUNK_BYTES);
    await send({ t: "ws", id, data: encode64(part), last: i + CHUNK_BYTES >= bytes.length });
  }
}

export class WsReader {
  private parts: Uint8Array<ArrayBuffer>[] = [];
  private size = 0;
  push(frame: Extract<Frame, { t: "ws" }>, max = MAX_WS): string | undefined {
    const bytes = unchunk(frame.data);
    this.size += bytes.byteLength;
    if (this.size > max) { this.clear(); throw new Error("message size"); }
    this.parts.push(bytes);
    if (!frame.last) return;
    const merged = new Uint8Array(this.size);
    let offset = 0;
    for (const part of this.parts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    this.clear();
    return decodeText(merged);
  }
  clear() { this.parts = []; this.size = 0; }
}

export function unchunk(data: string): Uint8Array<ArrayBuffer> {
  if (typeof data !== "string" || data.length > CHUNK_BYTES * 4 / 3) throw new Error("chunk size");
  return decode64(data);
}

/** Streaming responses send a chunk only once the receiving stream has room for it. */
export class Credits {
  private available = 0;
  private wake?: () => void;
  add() {
    this.available = Math.min(16, this.available + 1);
    this.wake?.();
  }
  async take(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.available) await new Promise<void>((resolve, reject) => {
      const abort = () => { this.wake = undefined; reject(signal.reason); };
      this.wake = () => {
        this.wake = undefined;
        signal.removeEventListener("abort", abort);
        resolve();
      };
      signal.addEventListener("abort", abort, { once: true });
    });
    this.available--;
  }
}
