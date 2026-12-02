import type { SignalGitHub } from "./github.ts";
import { Cipher, encodeText, freshSignal, makeSignal, signalFile, type Batch, type Direction, type Frame, type Signal, type Signals, type SignalType } from "./protocol.ts";

export type Cursors = Partial<Record<SignalType, { id: string; seq: number }>>;

export class Mailbox {
  private readonly cipher: Cipher;
  private previous = Promise.resolve();
  private readonly shas: Partial<Record<SignalType, string>> = {};
  private sequence = 0;
  constructor(private readonly api: SignalGitHub, key: string, private readonly pcId: string, private readonly deviceId: string,
    readonly cursors: Cursors, private readonly direction: Direction, private readonly branch: string) {
    this.cipher = new Cipher(key, deviceId);
  }

  write<K extends SignalType>(type: K, value: Signals[K], onMade?: (id: string) => void): Promise<string> {
    const task = this.previous.then(async () => {
      this.sequence = Math.max(this.sequence + 1, Date.now() * 1024);
      const message = makeSignal(type, value, this.sequence);
      onMade?.(message.id);
      const file = signalFile(this.pcId, this.deviceId, type);
      const body = await this.cipher.seal(this.direction, message);
      this.shas[type] = await this.api.put(file, this.branch, body, this.shas[type]);
      return message.id;
    });
    this.previous = task.then(() => {}, () => {});
    return task;
  }

  async read<K extends SignalType>(type: K, ref: string): Promise<Signal<K> | undefined> {
    const raw = await this.api.get(signalFile(this.pcId, this.deviceId, type), ref);
    if (!raw || raw.length > 12 * 1024 * 1024) return;
    const message = await this.cipher.open(this.direction === "pc" ? "phone" : "pc", type, raw);
    if (message && freshSignal(message, this.cursors[type])) return message;
  }

  accept(message: Signal<SignalType>) {
    this.cursors[message.type] = { id: message.id, seq: message.seq };
  }
  async idle() { await this.previous; }
}

const MAX_BATCH = 2 * 1024 * 1024;
const MAX_QUEUE = 8 * 1024 * 1024;

/** Retain unacknowledged frames when overwriting a mailbox. The receiver applies each frame once. */
export class SlowQueue {
  private frames: { frame: Frame; size: number }[] = [];
  private size = 0;
  private start = 1;
  received = 0;
  constructor(readonly session: string) {}

  get pending() { return this.frames.length > 0; }
  get next() { return this.start + this.frames.length; }
  get acknowledged() { return this.start - 1; }

  push(frame: Frame) {
    const size = encodeText(JSON.stringify(frame)).length;
    if (this.size + size > MAX_QUEUE) throw new Error("slow queue full");
    this.frames.push({ frame, size });
    this.size += size;
  }

  acknowledge(ack: number) {
    if (!Number.isSafeInteger(ack) || ack < this.start || ack >= this.next) return;
    for (const entry of this.frames.splice(0, ack - this.start + 1)) this.size -= entry.size;
    this.start = ack + 1;
  }

  batch(): Batch {
    let bytes = 0;
    const frames: Frame[] = [];
    for (const entry of this.frames) {
      bytes += entry.size;
      if (bytes > MAX_BATCH) break;
      frames.push(entry.frame);
    }
    return { frames, session: this.session, start: this.start, ack: this.received, more: frames.length < this.frames.length || undefined };
  }

  receive(batch: Batch, frame: (frame: Frame) => void): boolean {
    if (batch.session !== this.session || !Array.isArray(batch.frames) || batch.frames.length > 20_000
      || !Number.isSafeInteger(batch.start) || batch.start < 1 || batch.start > this.received + 1) return false;
    this.acknowledge(batch.ack);
    for (let i = Math.max(0, this.received + 1 - batch.start); i < batch.frames.length; i++) {
      const part = batch.frames[i];
      if (part && typeof part.t === "string") frame(part);
      this.received = batch.start + i;
    }
    return true;
  }
}
