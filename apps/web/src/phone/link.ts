import { WriteBudget, SignalError, SignalGitHub } from "../../../../packages/core/src/phone/github.ts";
import { FrameWriter, parseFrame, type SendFrame } from "../../../../packages/core/src/phone/framing.ts";
import { Mailbox, SlowQueue } from "../../../../packages/core/src/phone/mailbox.ts";
import { branchFor, combineSignals, PHONE_PROTO, randomId, STUN, validToken, wait, type Answer, type Frame, type Offer } from "../../../../packages/core/src/phone/protocol.ts";
import { savePhone, type SavedPair } from "./storage.ts";

export type LinkState = "looking" | "connecting" | "direct" | "slow" | "off" | "other" | "update" | "pwa_update" | "auth" | "rate" | "unavailable";
type Listener = (frame: Frame) => void;
let active: PhoneLink | undefined;
export const activeLink = () => active;
export const setActiveLink = (link?: PhoneLink) => { active = link; };
export const isRemote = import.meta.env?.MODE === "remote";

export class PhoneLink {
  state: LinkState = "looking";
  started = Date.now();
  vapid?: string;
  private readonly abort = new AbortController();
  private readonly budget: WriteBudget;
  private readonly api: SignalGitHub;
  private readonly mailbox: Mailbox;
  private readonly listeners = new Set<Listener>();
  private readonly changed = new Set<() => void>();
  private readonly tabId = randomId();
  private session = randomId();
  private queue = new SlowQueue(this.session);
  private direct?: { pc: RTCPeerConnection; channel: RTCDataChannel; send: SendFrame; stop: AbortController };
  private sendFrame?: SendFrame;
  private attempt?: AbortController;
  private etag?: string;
  private pendingAnswer?: { id: string; found?: Answer };
  private presence = 0;
  private nextDirect = 0;
  private lastDown = 0;
  private published = 0;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private pollWake?: () => void;
  private loop?: Promise<void>;
  private visible = !document.hidden;
  private lastHidden = 0;
  private phoneLock?: ReturnType<typeof setInterval>;
  private revision = 0;
  private latestPong = 0;

  constructor(readonly pair: SavedPair) {
    this.budget = new WriteBudget(60, 20, pair.writes, (writes) => { pair.writes = writes; this.save(); });
    this.api = new SignalGitHub(pair.token, pair.repo, this.budget, fetch, this.abort.signal);
    this.mailbox = new Mailbox(this.api, pair.key, pair.pcId, pair.deviceId, pair.cursors, "phone", branchFor(pair.deviceId));
  }
  get ready() { return this.state === "direct" || this.state === "slow"; }
  snapshot = () => this.revision;
  subscribe = (callback: () => void) => {
    this.changed.add(callback);
    return () => this.changed.delete(callback);
  };
  listen(callback: Listener) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  start() {
    document.addEventListener("visibilitychange", this.visibility);
    window.addEventListener("online", this.resume);
    window.addEventListener("pageshow", this.resume);
    if (navigator.locks) {
      const acquire = () => navigator.locks.request(`youhaness-phone-${this.pair.deviceId}`, { ifAvailable: true }, async (lock) => {
        if (!lock) return false;
        if (!this.abort.signal.aborted) await this.run();
        return true;
      });
      void (async () => {
        if (await acquire()) return;
        await wait(350, this.abort.signal);
        if (!await acquire()) this.status("other");
      })().catch(() => this.status("unavailable"));
    } else {
      // Older WebKit: keep a short lease while this page owns the connection.
      try {
        const key = `youhaness.tab.${this.pair.deviceId}`;
        const renew = () => localStorage.setItem(key, JSON.stringify({ id: this.tabId, until: Date.now() + 20_000 }));
        const held = JSON.parse(localStorage.getItem(key) ?? "null") as { id: string; until: number } | null;
        if (held && held.until > Date.now()) { this.status("other"); return; }
        renew();
        this.phoneLock = setInterval(renew, 5000);
        this.abort.signal.addEventListener("abort", () => {
          clearInterval(this.phoneLock);
          if (localStorage.getItem(key)?.includes(this.tabId)) localStorage.removeItem(key);
        }, { once: true });
        void this.run();
      } catch { this.status("unavailable"); }
    }
  }

  stop() {
    this.abort.abort();
    this.attempt?.abort();
    this.closeDirect();
    this.sendFrame = undefined;
    this.pollWake?.();
    clearTimeout(this.flushTimer);
    document.removeEventListener("visibilitychange", this.visibility);
    window.removeEventListener("online", this.resume);
    window.removeEventListener("pageshow", this.resume);
    this.ping();
  }

  send(frame: Frame) {
    if (!this.sendFrame) return Promise.reject(new Error("offline"));
    return this.sendFrame(frame);
  }

  private save() { void savePhone(this.pair).catch(() => {}); }
  private ping() { this.revision++; for (const callback of this.changed) callback(); }
  private status(state: LinkState) {
    if (this.abort.signal.aborted || this.state === state) return;
    this.state = state;
    this.ping();
  }

  private readonly visibility = () => {
    this.visible = !document.hidden;
    if (!this.visible) this.lastHidden = Date.now();
    if (this.sendFrame) void this.send({ t: "visibility", visible: this.visible }).catch(() => {});
    if (this.state === "slow") {
      this.presence = 0;
      this.pollWake?.();
    }
    if (this.visible) this.resume();
  };
  private readonly resume = () => {
    this.pollWake?.();
    const current = this.direct;
    if (this.state === "direct" && current) {
      const stamp = Date.now();
      void this.send({ t: "ping", stamp }).catch(() => {});
      setTimeout(() => {
        if (this.direct !== current || this.latestPong >= stamp || this.abort.signal.aborted) return;
        this.closeDirect();
        this.status("off");
        this.started = Date.now() - 35_000;
      }, 4000);
    }
    if (this.state === "slow" && Date.now() - this.lastHidden > 20_000) this.nextDirect = 0;
  };

  private async run() {
    this.loop = this.poll();
    try {
      await this.connect();
      while (!this.abort.signal.aborted) {
        await wait(1000, this.abort.signal);
        if (this.state === "slow" && this.visible && Date.now() >= this.nextDirect && !this.attempt) {
          this.nextDirect = Date.now() + 120_000;
          if (this.budget.batching() === 8000) await this.connect(true);
        } else if ((this.state === "off" || this.state === "rate") && this.visible && Date.now() - this.started > 35_000 && !this.attempt) {
          await this.connect();
        }
      }
    } catch { /* stopped */ }
    await this.loop;
  }

  private async connect(background = false) {
    if (this.attempt || this.abort.signal.aborted) return;
    const attempt = new AbortController();
    this.attempt = attempt;
    const signal = combineSignals(attempt.signal, this.abort.signal);
    let rtc: PhoneLink["direct"];
    this.started = Date.now();
    if (!background) {
      this.sendFrame = undefined;
      this.session = randomId();
      this.queue = new SlowQueue(this.session);
      this.published = 0;
      this.status("looking");
    }
    try {
      const forceSlow = location.hostname === "127.0.0.1" && new URLSearchParams(location.search).has("forceSlow");
      const local = location.hostname === "127.0.0.1" && new URLSearchParams(location.search).has("testRtc");
      let sdp = "";
      if (!forceSlow && typeof RTCPeerConnection !== "undefined") {
        const pc = new RTCPeerConnection({ iceServers: local ? [] : STUN.map((urls) => ({ urls })) });
        const channel = pc.createDataChannel("app", { ordered: true });
        const end = new AbortController();
        const writer = new FrameWriter((raw) => channel.send(raw), () => channel.bufferedAmount, end.signal);
        rtc = { pc, channel, stop: end, send: writer.send };
        const candidate = rtc;
        const fail = () => {
          candidate.stop.abort();
          if (this.direct === candidate) {
            this.closeDirect();
            this.status("off");
            this.started = Date.now() - 35_000;
          }
        };
        channel.addEventListener("close", fail);
        channel.addEventListener("error", fail);
        pc.addEventListener("connectionstatechange", () => {
          if (pc.connectionState === "failed" || pc.connectionState === "closed") fail();
          if (pc.connectionState === "disconnected") setTimeout(() => { if (pc.connectionState === "disconnected") fail(); }, 3500);
        });
        channel.addEventListener("message", (e) => {
          const frame = parseFrame(e.data);
          if (frame && this.direct === candidate) this.receive(frame);
        });
        const gathered = new AbortController();
        pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") gathered.abort(); });
        await pc.setLocalDescription(await pc.createOffer());
        if (pc.iceGatheringState !== "complete") await wait(3000, combineSignals(signal, gathered.signal)).catch(() => {});
        sdp = pc.localDescription?.sdp ?? "";
      }
      signal.throwIfAborted();
      const connection = (navigator as Navigator & { connection?: { effectiveType?: string; type?: string } }).connection;
      const offer: Offer = { sdp, name: phoneName(navigator.userAgent), started: this.started,
        network: connection?.type ?? connection?.effectiveType, proto: PHONE_PROTO, session: this.session, forceSlow };
      await this.mailbox.write("offer", offer, (id) => { this.pendingAnswer = { id }; this.pollWake?.(); });
      const deadline = Date.now() + 20_000;
      while (!this.pendingAnswer?.found && Date.now() < deadline) await wait(100, signal);
      const answer = this.pendingAnswer?.found;
      if (!answer) { if (!background) this.status("off"); return; }
      if (answer.proto > PHONE_PROTO || (answer.proto === PHONE_PROTO && newer(answer.version, __YOUHANESS_VERSION__))) {
        const key = `youhaness.refresh.${answer.proto}.${answer.version}`;
        if (!sessionStorage.getItem(key)) {
          sessionStorage.setItem(key, "1");
          location.reload();
          return;
        }
        if (answer.proto > PHONE_PROTO) { this.status("pwa_update"); return; }
      }
      if (!background) this.status("connecting");
      if (rtc && typeof answer.sdp === "string" && answer.sdp.length < 100_000) {
        try {
          const candidate = rtc;
          await rtc.pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
          const end = Date.now() + 12_000;
          while (candidate.channel.readyState !== "open" && Date.now() < end && !candidate.stop.signal.aborted) await wait(75, signal);
          if (candidate.channel.readyState === "open") {
            this.direct = candidate;
            this.sendFrame = candidate.send;
            await this.hello();
            // Wait for the hello reply before offering the application socket.
            const helloEnd = Date.now() + 5000;
            while (this.direct === candidate && this.state !== "direct" && this.state !== "update" && Date.now() < helloEnd) await wait(50, signal);
            if (this.state === "direct" || this.state === "update") return;
            this.closeDirect();
          }
        } catch { if (this.direct === rtc) this.closeDirect(); }
      }
      if (!background) {
        this.sendFrame = (frame) => {
          try { this.queue.push(frame); this.flush(75); return Promise.resolve(); }
          catch (error) { return Promise.reject(error); }
        };
        this.presence = 0;
        this.lastDown = Date.now();
        await this.hello();
      }
      this.nextDirect = Date.now() + 120_000;
    } catch (error) {
      if (!background && !signal.aborted) {
        if (error instanceof SignalError && error.status === 401) this.status("auth");
        else if (error instanceof SignalError && error.retryAt) { this.status("rate"); this.started = error.retryAt - 35_000; }
        else this.status("off");
      }
    } finally {
      this.pendingAnswer = undefined;
      if (rtc && this.direct !== rtc) { rtc.stop.abort(); rtc.pc.close(); }
      this.attempt = undefined;
      attempt.abort();
    }
  }

  private async hello() {
    await this.send({ t: "hello", proto: PHONE_PROTO, version: __YOUHANESS_VERSION__ });
    await this.send({ t: "visibility", visible: this.visible });
  }

  private receive(frame: Frame) {
    if (frame.t === "pong") { this.latestPong = frame.stamp; return; }
    if (frame.t === "credential") {
      if (this.direct && validToken(frame.token)) { this.pair.token = frame.token; this.api.token = frame.token; this.save(); }
      return;
    }
    if (frame.t === "hello") {
      this.vapid = typeof frame.vapid === "string" ? frame.vapid : undefined;
      if (frame.proto !== PHONE_PROTO) this.status(frame.proto > PHONE_PROTO ? "pwa_update" : "update");
      else this.status(this.direct ? "direct" : "slow");
    }
    for (const listener of this.listeners) listener(frame);
  }

  private closeDirect() {
    const current = this.direct;
    this.direct = undefined;
    if (!current) return;
    current.stop.abort();
    current.pc.close();
    this.sendFrame = undefined;
  }

  private async poll() {
    const signal = this.abort.signal;
    while (!signal.aborted) {
      let interval = this.pendingAnswer ? 1000 : 3000;
      try {
        const slow = !!this.sendFrame && !this.direct;
        if (slow && this.visible && Date.now() - this.presence > 120_000) await this.writePresence();
        if (slow && Date.now() - this.lastDown > 100_000) {
          this.sendFrame = undefined;
          this.status("off");
          this.started = Date.now() - 35_000;
        }
        if (this.pendingAnswer || slow) {
          const changed = await this.api.refs("pc", this.etag);
          const head = changed?.refs[0]?.object.sha;
          if (head) {
            if (this.pendingAnswer) {
              const answer = await this.mailbox.read("answer", head);
              if (answer && answer.value.offerId === this.pendingAnswer.id) {
                this.pendingAnswer.found = answer.value;
                this.mailbox.accept(answer);
                this.save();
              }
            }
            if (slow) {
              const down = await this.mailbox.read("down", head);
              if (down?.value.restart && down.value.session === this.session) {
                this.mailbox.accept(down);
                this.save();
                this.sendFrame = undefined;
                this.status("off");
                this.started = Date.now() - 35_000;
              } else if (down && this.queue.receive(down.value, (frame) => this.receive(frame))) {
                this.lastDown = Date.now();
                this.mailbox.accept(down);
                this.save();
                if (this.queue.pending && this.queue.next > this.published) this.flush();
              }
            }
            this.etag = changed.etag;
          }
        }
        if (this.direct && this.visible && Date.now() - this.presence > 20_000) {
          await this.send({ t: "visibility", visible: true });
          this.presence = Date.now();
        }
        if (this.state === "slow" && !this.visible && this.presence === 0) await this.writePresence();
        if (this.visible && this.ready && Date.now() - (this.pair.collected ?? 0) > 3_600_000) {
          this.pair.collected = Date.now();
          this.save();
          await this.mailbox.idle();
          await this.api.collect(branchFor(this.pair.deviceId), (path) =>
            path.startsWith(`${this.pair.pcId}/${this.pair.deviceId}/`) && /\/(offer|up|presence)\.json$/.test(path));
        }
      } catch (error) {
        if (error instanceof SignalError && error.status === 401 && !this.direct) this.status("auth");
        if (error instanceof SignalError && error.retryAt) interval = Math.max(interval, Math.min(60_000, error.retryAt - Date.now()));
      }
      await new Promise<void>((resolve) => {
        const wake = () => { clearTimeout(timer); this.pollWake = undefined; resolve(); };
        const timer = setTimeout(wake, interval);
        this.pollWake = wake;
        if (signal.aborted) wake();
      });
    }
  }

  private async writePresence() {
    await this.mailbox.write("presence", { visible: this.visible, session: this.session, ack: this.queue.received });
    this.presence = Date.now();
  }

  private flush(ms = 0) {
    if (this.flushTimer || this.abort.signal.aborted) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      if (this.direct || !this.sendFrame || this.abort.signal.aborted) return;
      const batch = this.queue.batch();
      if (!batch.frames.length) return;
      void this.mailbox.write("up", batch).then(() => {
        this.published = batch.start + batch.frames.length;
        // Both files may have changed since the last ref check.
        this.etag = undefined;
        this.pollWake?.();
      }, (error: unknown) => {
        if (error instanceof SignalError && error.status === 401) { this.status("auth"); return; }
        const delay = error instanceof SignalError && error.retryAt ? error.retryAt - Date.now() : this.budget.batching();
        this.flush(Math.max(1000, Math.min(60_000, delay)));
      });
    }, ms);
  }
}

function phoneName(ua: string) {
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  return "Youhaness";
}

function newer(remote: string, current: string) {
  const other = remote.split(".").map(Number);
  for (const [index, value] of current.split(".").map(Number).entries()) {
    const compared = other[index] ?? 0;
    if (compared !== value) return compared > value;
  }
  return false;
}
