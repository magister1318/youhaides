import { WriteBudget, SignalError, SignalGitHub } from "../../../../packages/core/src/phone/github.ts";
import { FrameWriter, MAX_FRAME, parseFrame, sendWs, WsReader, type SendFrame } from "../../../../packages/core/src/phone/framing.ts";
import { candidateErrorMessage, countCandidates, markIceState, readIceCandidate, sdpCandidates, splitIceSdp,
  type CheckingPair, type PhoneIceReport } from "../../../../packages/core/src/phone/ice-diagnostics.ts";
import { phoneInstall } from "../../../../packages/core/src/phone/install.ts";
import { Mailbox, SlowQueue } from "../../../../packages/core/src/phone/mailbox.ts";
import { branchFor, combineSignals, encodeText, PHONE_PROTO, randomId, STUN, validToken, wait, type Answer, type Connection, type Frame, type Offer } from "../../../../packages/core/src/phone/protocol.ts";
import { DirectAttemptWindow, directRetryDelay, ParallelConnection, rememberDirect } from "./connection.ts";
import { summarizeIceStats } from "./ice-stats.ts";
import { installed } from "./push.ts";
import { browserInstallId, savePhone, type SavedPair } from "./storage.ts";

export type LinkState = "looking" | "connecting" | "direct" | "slow" | "off" | "other" | "update" | "pwa_update" | "auth" | "rate" | "unavailable" | "standalone_active";
type Listener = (frame: Frame) => void;
type AppListener = (data: string, resync: boolean) => void;
type NetworkInformation = EventTarget & { effectiveType?: string; type?: string };
type Candidate = { pc: RTCPeerConnection; send: SendFrame; stop: AbortController; reader: WsReader; hello: boolean; network: string };
type DirectCandidate = Extract<Frame, { t: "direct-candidate" }>;
const DIRECT_MS = 20_000;
const PRESENCE_MS = 120_000;
const slowReplyTypes = new Set(["history", "fileHistory", "projectCreated", "moveInfo", "review", "library", "diagnostics", "searchResults", "memory",
  "notice", "folders", "folderPicked", "mcp", "mcpLogin", "sendFailed", "error"]);
let active: PhoneLink | undefined;
export const activeLink = () => active;
export const setActiveLink = (link?: PhoneLink) => { active = link; };
export const isRemote = import.meta.env?.MODE === "remote";

export class PhoneLink {
  state: LinkState = "looking";
  started = Date.now();
  vapid?: string;
  lastSlowUpdate = 0;
  budgetLimited = false;
  private readonly abort = new AbortController();
  private readonly budget: WriteBudget;
  private readonly api: SignalGitHub;
  private readonly mailbox: Mailbox;
  private readonly listeners = new Set<Listener>();
  private readonly changed = new Set<() => void>();
  private readonly tabId = randomId();
  private readonly install = phoneInstall(browserInstallId(), navigator.userAgent, navigator.maxTouchPoints, installed());
  private readonly connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  private readonly slowReader = new WsReader();
  private session = randomId();
  private socket = randomId();
  private queue = new SlowQueue(this.session);
  private race!: ParallelConnection;
  private direct?: Candidate;
  private candidate?: Candidate;
  private attempt?: AbortController;
  private directFailures = 0;
  private etag?: string;
  private pendingAnswer?: { id: string; found?: { value: Answer; at: number; ms: number }; bootstrap?: boolean;
    addCandidate?: (frame: DirectCandidate) => void };
  private setup?: Offer;
  private slowEnabled = false;
  private legacyStarted = false;
  private slowDrainUntil = 0;
  private fastUntil = 0;
  private appListener?: AppListener;
  private inbox: { data: string; resync: boolean }[] = [];
  private sendingApp = false;
  private lastSlowCommand = 0;
  private handoff?: Promise<void>;
  private presence = 0;
  private nextDirect = 0;
  private lastDown = 0;
  private published = 0;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private flushing = false;
  private pollWake?: () => void;
  private loop?: Promise<void>;
  private visible = !document.hidden;
  private hiddenAt = 0;
  private phoneLock?: ReturnType<typeof setInterval>;
  private revision = 0;
  private latestPong = 0;

  constructor(readonly pair: SavedPair) {
    this.budget = new WriteBudget(60, 20, pair.writes, (writes) => { pair.writes = writes; this.save(); });
    this.api = new SignalGitHub(pair.token, pair.repo, this.budget, fetch, this.abort.signal);
    this.mailbox = new Mailbox(this.api, pair.key, pair.pcId, pair.deviceId, pair.cursors, "phone", branchFor(pair.deviceId));
  }
  get ready() { return this.state === "direct" || this.state === "slow"; }
  get firstScreenMs() { return this.race?.firstScreenMs; }
  get upgraded() { return this.state === "direct" && !!this.slowDrainUntil; }
  get drainingSlow() { return this.upgraded && this.slowEnabled; }
  snapshot = () => this.revision;
  subscribe = (callback: () => void) => {
    this.changed.add(callback);
    return () => this.changed.delete(callback);
  };
  listen(callback: Listener) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  listenApp(callback: AppListener) {
    this.appListener = callback;
    const inbox = this.inbox;
    this.inbox = [];
    for (const { data, resync } of inbox) callback(data, resync);
    return () => { if (this.appListener === callback) this.appListener = undefined; };
  }

  start() {
    document.addEventListener("visibilitychange", this.visibility);
    window.addEventListener("online", this.networkChanged);
    window.addEventListener("pageshow", this.resume);
    this.connection?.addEventListener?.("change", this.networkChanged);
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
    this.candidate?.stop.abort();
    this.closeDirect();
    this.slowEnabled = false;
    this.pollWake?.();
    clearTimeout(this.flushTimer);
    document.removeEventListener("visibilitychange", this.visibility);
    window.removeEventListener("online", this.networkChanged);
    window.removeEventListener("pageshow", this.resume);
    this.connection?.removeEventListener?.("change", this.networkChanged);
    this.ping();
  }

  send(frame: Frame) {
    const send = this.direct?.send ?? (this.slowEnabled ? this.sendSlow : undefined);
    return send ? send(frame) : Promise.reject(new Error("offline"));
  }

  sendOn(mode: Connection, frame: Frame) {
    if (mode === "slow" && this.slowEnabled) return this.sendSlow(frame);
    if (mode === "direct" && this.direct) return this.direct.send(frame);
    return Promise.reject(new Error("offline"));
  }

  async sendApp(text: string, signal: AbortSignal) {
    if (this.handoff) await this.handoff;
    const send = this.direct?.send ?? (this.slowEnabled ? this.sendSlow : undefined);
    if (!this.ready || !send) throw new Error("offline");
    const slow = !this.direct;
    this.sendingApp = true;
    try {
      await sendWs(send, this.socket, text, signal);
      if (slow) this.lastSlowCommand = this.queue.next - 1;
      if (slow && /^\{"type":"(?:send|spawnThread|resolveApproval|chooseDecision|answerDecision)"/.test(text)) {
        this.fastUntil = Date.now() + DIRECT_MS;
        this.pollWake?.();
      }
    } finally { this.sendingApp = false; }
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
    if (!this.visible) this.hiddenAt = Date.now();
    else if (this.hiddenAt && !this.connection?.addEventListener && Date.now() - this.hiddenAt > DIRECT_MS) {
      // WebKit has no connection-change event. A return to the app can follow a network change.
      this.nextDirect = 0;
    }
    if (this.direct) void this.send({ t: "visibility", visible: this.visible }).catch(() => {});
    if (this.slowEnabled && !this.direct) this.presence = 0;
    this.pollWake?.();
    if (this.visible) this.resume();
  };

  private readonly networkChanged = () => {
    this.nextDirect = 0;
    if (!this.direct) this.attempt?.abort();
    this.resume();
  };

  private readonly resume = () => {
    this.pollWake?.();
    const current = this.direct;
    if (!current) return;
    const stamp = Date.now();
    void this.send({ t: "ping", stamp }).catch(() => {});
    setTimeout(() => {
      if (this.direct === current && this.latestPong < stamp && !this.abort.signal.aborted) this.lostDirect();
    }, 4000);
  };

  private network() {
    const value = this.connection?.type ?? this.connection?.effectiveType;
    return value && /^[\w-]{1,24}$/.test(value) ? value : "unknown";
  }

  private async run() {
    this.loop = this.poll();
    try {
      await this.connect();
      while (!this.abort.signal.aborted) {
        await wait(250, this.abort.signal);
        if (this.state === "slow" && this.visible && Date.now() >= this.nextDirect && !this.attempt) {
          void this.tryDirect();
        } else if ((this.state === "off" || this.state === "rate") && this.visible && Date.now() - this.started > 35_000 && !this.attempt) {
          await this.connect();
        }
      }
    } catch { /* stopped */ }
    await this.loop;
  }

  private async connect() {
    this.started = Date.now();
    const start = performance.now();
    const network = this.network();
    this.race = new ParallelConnection(() => Math.round(performance.now() - start), (this.pair.directFailures?.[network] ?? 0) >= 2);
    this.session = randomId();
    this.socket = randomId();
    this.queue = new SlowQueue(this.session);
    this.slowReader.clear();
    this.inbox = [];
    this.published = 0;
    this.fastUntil = 0;
    this.lastSlowCommand = 0;
    this.slowDrainUntil = 0;
    this.lastSlowUpdate = 0;
    this.directFailures = 0;
    this.budgetLimited = false;
    this.etag = undefined;
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    this.slowEnabled = true;
    this.legacyStarted = false;
    this.lastDown = this.started;
    this.presence = this.started;
    this.status("looking");
    const params = new URLSearchParams(location.search);
    const forceSlow = location.hostname === "127.0.0.1" && params.has("forceSlow");
    const offer: Offer = { sdp: "", name: this.install.platform, started: this.started, network, proto: PHONE_PROTO, session: this.session,
      install: this.install, forceSlow, setup: { visible: this.visible, socket: this.socket, version: __YOUHANESS_VERSION__ } };
    this.setup = offer;
    const boot = this.race.start(
      () => this.mailbox.write("offer", offer, (id) => { this.pendingAnswer = { id, bootstrap: true }; }),
      (setup) => this.tryDirect(setup),
    );
    this.pollWake?.();
    try {
      await boot;
      if (this.state === "looking") this.status("connecting");
      const deadline = this.started + 22_000;
      while (!this.ready && this.slowEnabled && (Date.now() < deadline || this.attempt)) await wait(50, this.abort.signal);
      if (!this.ready && (this.state === "looking" || this.state === "connecting")) this.goOffline(false);
    } catch (error) {
      if (!this.ready && !this.abort.signal.aborted) {
        this.goOffline(false);
        if (error instanceof SignalError && error.status === 401) this.status("auth");
        else if (error instanceof SignalError && error.retryAt) { this.status("rate"); this.started = error.retryAt - 35_000; }
      }
    }
  }

  private async tryDirect(boot?: Promise<string>) {
    const setup = this.setup;
    if (!setup || this.attempt || this.abort.signal.aborted || this.direct) return;
    const attempt = new AbortController();
    this.attempt = attempt;
    const signal = combineSignals(attempt.signal, this.abort.signal);
    const network = this.network();
    let candidate: Candidate | undefined;
    let answering: typeof this.pendingAnswer;
    let attempted = false;
    let failed = false;
    let mapped: ReturnType<typeof readIceCandidate>;
    let checkingTimer: ReturnType<typeof setInterval> | undefined;
    let finished = false;
    const remoteCandidateErrors = new Set<ReturnType<typeof candidateErrorMessage>>();
    const report: PhoneIceReport = { outcome: "given-up", ice: [], connection: [], localCandidates: countCandidates([]),
      statsAvailable: false, pairs: [], omittedPairs: 0, remoteCandidatesAdded: 0, remoteCandidateErrorCount: 0 };
    const checkingPairs = new Map<string, CheckingPair>();
    const gatheredCandidates = new Map<string, NonNullable<ReturnType<typeof readIceCandidate>>>();
    const race = this.race;
    try {
      if (setup.forceSlow || typeof RTCPeerConnection === "undefined") {
        await boot;
        attempted = true;
        return;
      }
      const local = location.hostname === "127.0.0.1" && new URLSearchParams(location.search).has("testRtc");
      attempted = true;
      const pc = new RTCPeerConnection({ iceServers: local ? [] : STUN.map((urls) => ({ urls })) });
      const channel = pc.createDataChannel("app", { ordered: true });
      const stop = new AbortController();
      const writer = new FrameWriter((raw) => channel.send(raw), () => channel.bufferedAmount, stop.signal);
      const current: Candidate = { pc, stop, send: writer.send, reader: new WsReader(), hello: false, network };
      candidate = this.candidate = current;
      const fail = () => { if (this.direct === current) this.lostDirect(); };
      channel.addEventListener("close", fail);
      channel.addEventListener("error", fail);
      let sampling = false;
      const sampleChecking = () => {
        if (finished || sampling || pc.iceConnectionState !== "checking") return;
        sampling = true;
        void pc.getStats().then((stats) => {
          if (finished) return;
          const { statsCounts } = summarizeIceStats(stats, mapped, checkingPairs);
          const previous = report.checkingStats;
          if (!previous || statsCounts.pairs > previous.pairs ||
            (statsCounts.pairs === previous.pairs && statsCounts.remote + statsCounts.local > previous.remote + previous.local)) {
            report.checkingStats = statsCounts;
          }
        }).catch(() => {}).finally(() => { sampling = false; });
      };
      const markIce = () => {
        markIceState(report.ice, pc.iceConnectionState, race.elapsed(), true);
        if (finished) return;
        if (pc.iceConnectionState === "checking") {
          if (checkingTimer === undefined) {
            sampleChecking();
            checkingTimer = setInterval(sampleChecking, 2000);
          }
        } else {
          clearInterval(checkingTimer);
          checkingTimer = undefined;
        }
      };
      const markConnection = () => markIceState(report.connection, pc.connectionState, race.elapsed(), false);
      markIce();
      markConnection();
      pc.addEventListener("iceconnectionstatechange", markIce);
      pc.addEventListener("connectionstatechange", () => {
        markConnection();
        if (pc.connectionState === "failed" || pc.connectionState === "closed") fail();
        if (pc.connectionState === "disconnected") setTimeout(() => { if (pc.connectionState === "disconnected") fail(); }, 3500);
      });
      channel.addEventListener("message", (event) => {
        const frame = parseFrame(event.data);
        if (frame && (this.candidate === current || this.direct === current)) this.receive(frame, current);
      });
      const gathered = new AbortController();
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") gathered.abort(); });
      const candidates = new Map<string, string>();
      const signaled = new Set<string>();
      const lateRemote = new Map<string, DirectCandidate>();
      let applyLate: ((frame: DirectCandidate) => void) | undefined;
      let offerPublished = false;
      const sendLateCandidates = () => {
        if (!offerPublished || !answering || this.candidate !== current || signal.aborted || !this.slowEnabled) return;
        for (const [line, mid] of candidates) {
          if (signaled.has(line)) continue;
          signaled.add(line);
          void this.sendSlow({ t: "direct-candidate", offerId: answering.id, candidate: line, mid }).catch(() => {});
        }
      };
      pc.addEventListener("icecandidate", ({ candidate }) => {
        if (!candidate?.candidate) return;
        const parsed = readIceCandidate(candidate.candidate);
        if (!parsed) return;
        gatheredCandidates.set(candidate.candidate, parsed);
        if (typeof candidate.sdpMid === "string") candidates.set(candidate.candidate, candidate.sdpMid);
        sendLateCandidates();
      });
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== "complete") await wait(3000, combineSignals(signal, gathered.signal)).catch(() => {});
      await boot;
      signal.throwIfAborted();
      const timing = new DirectAttemptWindow(performance.now());
      const sdp = pc.localDescription?.sdp ?? "";
      report.offerGatheringComplete = pc.iceGatheringState === "complete";
      report.offerCandidates = countCandidates(sdpCandidates(sdp));
      for (const line of sdp.split(/\r?\n/)) {
        if (line.startsWith("a=candidate:")) signaled.add(line.slice(2));
      }
      await this.mailbox.write("offer", { ...setup, network, sdp }, (id) => {
        this.pendingAnswer = answering = { id, addCandidate: (frame) => {
          if (finished || signal.aborted || lateRemote.size >= 64 || typeof frame.mid !== "string" || frame.mid.length > 80 ||
            typeof frame.candidate !== "string" || frame.candidate.length > 1024 || /[\r\n\0]/.test(frame.candidate)) return;
          const key = `${frame.mid}\0${frame.candidate}`;
          if (lateRemote.has(key)) return;
          lateRemote.set(key, frame);
          applyLate?.(frame);
        } };
        this.etag = undefined;
        this.pollWake?.();
      });
      offerPublished = true;
      sendLateCandidates();
      const keepTrying = () => timing.active(performance.now()) && !signal.aborted && !stop.signal.aborted && this.slowEnabled &&
        pc.iceConnectionState !== "failed" && pc.connectionState !== "failed" && channel.readyState !== "closed";
      while (!answering?.found && keepTrying()) await wait(50, signal);
      const receipt = answering?.found;
      if (!receipt) return;
      timing.answerReceived(receipt.at);
      const answer = receipt.value;
      if (!answer.sdp || answer.sdp.length >= 100_000 || !keepTrying()) return;
      if (answer.proto !== PHONE_PROTO) return;
      mapped = sdpCandidates(answer.sdp).find((entry) => entry.foundation === "youhaness" && entry.component === 1 && entry.protocol === "udp");
      report.answerCandidates = countCandidates(sdpCandidates(answer.sdp));
      const { description, media } = splitIceSdp(answer.sdp);
      report.answerApplied = false;
      await pc.setRemoteDescription({ type: "answer", sdp: description });
      report.answerApplied = true;
      const candidateError = (error: unknown) => {
        report.remoteCandidateErrorCount = (report.remoteCandidateErrorCount ?? 0) + 1;
        remoteCandidateErrors.add(candidateErrorMessage(error));
      };
      const add = async (line: string, section: typeof media[number]) => {
        if (finished || signal.aborted) return;
        try {
          await pc.addIceCandidate({ candidate: line, sdpMid: section.sdpMid, sdpMLineIndex: section.sdpMLineIndex });
          if (line) report.remoteCandidatesAdded = (report.remoteCandidatesAdded ?? 0) + 1;
        } catch (error) { candidateError(error); }
      };
      for (const section of media) {
        for (const line of section.candidates) await add(line, section);
        if (section.complete) await add("", section);
      }
      let additions = Promise.resolve();
      applyLate = ({ mid, candidate }) => {
        const section = media.find((entry) => entry.sdpMid === mid);
        if (!section) { candidateError(new Error("Candidate media section is invalid")); return; }
        if (section.complete || section.candidates.includes(candidate)) return;
        if (!candidate) section.complete = true;
        additions = additions.then(() => add(candidate, section));
      };
      for (const frame of lateRemote.values()) applyLate(frame);
      while (channel.readyState !== "open" && keepTrying()) await wait(50, signal);
      if (!keepTrying()) return;
      await this.hello(current.send);
      await current.send({ t: "answer-received", offerId: answer.offerId, ms: receipt.ms });
      // Drain commands already sent via GitHub before asking the direct bridge for its snapshot.
      while ((!current.hello || (answer.parallel && this.lastSlowCommand > this.queue.acknowledged) || this.sendingApp || this.race.waitingForSlow)
        && keepTrying()) await wait(50, signal);
      if (!keepTrying()) return;
      let release!: () => void;
      this.handoff = new Promise<void>((resolve) => { release = resolve; });
      try {
        await current.send({ t: "ws-open", id: this.socket, resume: this.state === "slow" });
        while (this.direct !== current && keepTrying()) await wait(25, signal);
      } finally {
        this.handoff = undefined;
        release();
      }
    } catch { failed = !signal.aborted; }
    finally {
      finished = true;
      clearInterval(checkingTimer);
      if (candidate && answering) {
        const { pc } = candidate;
        const connected = this.direct === candidate;
        markIceState(report.ice, pc.iceConnectionState, race.elapsed(), true);
        markIceState(report.connection, pc.connectionState, race.elapsed(), false);
        report.outcome = connected ? "connected" :
          failed || pc.iceConnectionState === "failed" || pc.connectionState === "failed" ? "failed" : "given-up";
        report.localCandidates = countCandidates(gatheredCandidates.values());
        report.remoteCandidateErrors = [...remoteCandidateErrors];
        report.checkingPairs = [...checkingPairs.values()];
        try {
          const stats = await Promise.race([pc.getStats(), wait(500).then(() => undefined)]);
          if (stats) {
            const summary = summarizeIceStats(stats, mapped);
            const localCandidates = gatheredCandidates.size ? {
              ...report.localCandidates,
              ipv4: Math.max(report.localCandidates.ipv4, summary.localCandidates.ipv4),
              ipv6: Math.max(report.localCandidates.ipv6, summary.localCandidates.ipv6),
              prflx: summary.localCandidates.prflx,
            } : summary.localCandidates;
            Object.assign(report, summary, { localCandidates, statsAvailable: true });
          }
        } catch { /* WebKit may reject stats after an ICE or document failure. */ }
        const frame = { t: "direct-diagnostics", offerId: answering.id, report } as const;
        const sendSlow = () => this.session === setup.session && this.slowEnabled
          ? this.sendSlow(frame).catch(() => {}) : undefined;
        if (connected) {
          const { firstScreenMs, directMs } = race;
          const selectedMapped = report.pairs.some((pair) => pair.selected && pair.remoteMapped === true);
          // Final pairs are sorted with the selected and mapped pairs first. Preserve the checking history.
          while (report.pairs.length > 1 && encodeText(JSON.stringify(frame)).byteLength > MAX_FRAME) {
            report.pairs.pop();
            report.omittedPairs++;
          }
          if (firstScreenMs !== undefined) {
            void candidate.send({ t: "screen", firstScreenMs, directMs, mapped: selectedMapped }).catch(() => {});
          }
          void candidate.send(frame).catch(sendSlow);
        } else void sendSlow();
      }
      if (candidate && this.direct !== candidate) {
        candidate.stop.abort();
        candidate.pc.close();
      }
      if ((!candidate || this.direct !== candidate) && attempted && !signal.aborted) {
        this.recordDirect(network, false);
        this.nextDirect = Date.now() + directRetryDelay(++this.directFailures);
      }
      if (this.pendingAnswer === answering) this.pendingAnswer = undefined;
      if (this.candidate === candidate) this.candidate = undefined;
      this.attempt = undefined;
    }
  }

  private recordDirect(network: string, worked: boolean) {
    rememberDirect(this.pair.directFailures ??= {}, network, worked);
    this.save();
  }

  private async hello(send: SendFrame) {
    await send({ t: "hello", proto: PHONE_PROTO, version: __YOUHANESS_VERSION__ });
    await send({ t: "visibility", visible: this.visible });
  }

  private receive(frame: Frame, candidate?: Candidate) {
    if (frame.t === "direct-candidate") {
      if (!candidate && this.pendingAnswer?.id === frame.offerId) this.pendingAnswer.addCandidate?.(frame);
      return;
    }
    if (frame.t === "retired") { this.retire(); return; }
    if (frame.t === "pong") { this.latestPong = frame.stamp; return; }
    if (frame.t === "credential") {
      if (candidate && candidate === this.direct && validToken(frame.token)) { this.pair.token = frame.token; this.api.token = frame.token; this.save(); }
      return;
    }
    if (frame.t === "hello") {
      if (!this.acceptVersion(frame)) return;
      if (candidate) candidate.hello = true;
      else if (this.pendingAnswer?.bootstrap) this.pendingAnswer = undefined;
      this.vapid = typeof frame.vapid === "string" ? frame.vapid : undefined;
      return;
    }
    if (frame.t === "ws" && frame.id === this.socket) {
      try {
        const message = (candidate?.reader ?? this.slowReader).push(frame);
        if (message !== undefined) this.receiveApp(message, candidate);
      } catch { /* invalid application frame */ }
      return;
    }
    if (frame.t !== "ws-ready" && (!candidate || candidate === this.direct)) {
      for (const listener of this.listeners) listener(frame);
    }
  }

  private receiveApp(data: string, candidate?: Candidate) {
    const type = (JSON.parse(data) as { type?: string }).type;
    if (candidate && candidate !== this.direct) {
      if (candidate.hello && type === "snapshot" && this.slowEnabled && !this.attempt?.signal.aborted) {
        this.race.snapshot("direct");
        if (this.race.mode === "direct") this.useDirect(candidate, data);
      }
      return;
    }
    if (this.direct && !candidate && (!this.slowDrainUntil || Date.now() > this.slowDrainUntil ||
      !type || !slowReplyTypes.has(type))) return;
    if (!this.ready && !candidate && type === "snapshot" && this.slowEnabled && (this.state === "looking" || this.state === "connecting")) {
      this.race.snapshot("slow");
      this.status("slow");
      void this.sendSlow({ t: "screen", firstScreenMs: this.race.firstScreenMs! }).catch(() => {});
    }
    if (this.ready) this.deliver(data);
  }

  private deliver(data: string, resync = false) {
    if (this.appListener) this.appListener(data, resync);
    else this.inbox.push({ data, resync });
  }

  private useDirect(candidate: Candidate, snapshot: string) {
    const upgrading = this.state === "slow";
    this.direct = candidate;
    this.slowDrainUntil = upgrading ? Date.now() + 12_000 : 0;
    this.slowEnabled = upgrading;
    this.recordDirect(candidate.network, true);
    this.status("direct");
    this.deliver(snapshot, upgrading);
  }

  private acceptVersion(info: Pick<Answer, "proto" | "version">) {
    if (!this.ready && (info.proto > PHONE_PROTO || (info.proto === PHONE_PROTO && newer(info.version, __YOUHANESS_VERSION__)))) {
      const key = `youhaness.refresh.${info.proto}.${info.version}`;
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, "1");
        location.reload();
        return false;
      }
    }
    if (info.proto !== PHONE_PROTO) {
      if (!this.ready) this.status(info.proto > PHONE_PROTO ? "pwa_update" : "update");
      return false;
    }
    return true;
  }

  private retire() {
    this.attempt?.abort();
    this.closeDirect();
    this.slowEnabled = false;
    this.status("standalone_active");
  }

  private lostDirect() {
    this.closeDirect();
    this.goOffline(true);
  }

  private goOffline(retryNow: boolean) {
    this.slowEnabled = false;
    if (this.pendingAnswer?.bootstrap) this.pendingAnswer = undefined;
    this.status("off");
    if (retryNow) this.started = Date.now() - 35_001;
  }

  private closeDirect() {
    const current = this.direct;
    this.direct = undefined;
    if (!current) return;
    current.stop.abort();
    current.pc.close();
  }

  private async poll() {
    const signal = this.abort.signal;
    while (!signal.aborted) {
      let interval = this.visible && (this.state === "looking" || this.state === "connecting" || this.attempt || Date.now() < this.fastUntil) ? 1000 : 3000;
      try {
        if (this.drainingSlow && Date.now() >= this.slowDrainUntil) {
          this.slowEnabled = false;
          this.ping();
        }
        if (this.slowEnabled && !this.direct &&
          ((this.ready && this.visible && Date.now() - this.presence > PRESENCE_MS) || !this.presence)) await this.writePresence();
        if (this.state === "slow" && Date.now() - this.lastDown > 100_000) this.goOffline(true);
        if (this.pendingAnswer || this.slowEnabled) await this.readPc();
        if (this.direct && this.visible && Date.now() - this.presence > 20_000) {
          await this.send({ t: "visibility", visible: true });
          this.presence = Date.now();
        }
        if (this.visible && this.ready && !this.attempt && Date.now() - (this.pair.collected ?? 0) > 3_600_000) {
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

  private async readPc() {
    const pending = this.pendingAnswer;
    const queue = this.queue;
    const changed = await this.api.refs("pc", this.etag);
    const head = changed?.refs[0]?.object.sha;
    if (!head) return;
    const current = () => queue === this.queue && !this.abort.signal.aborted;
    const readAnswer = async () => {
      if (!pending || pending.found) return;
      const answer = await this.mailbox.read("answer", head);
      if (!answer || !current() || this.pendingAnswer !== pending || answer.value.offerId !== pending.id) return;
      const ms = this.race.elapsed();
      pending.found = { value: answer.value, at: performance.now(), ms };
      this.mailbox.accept(answer);
      this.save();
      if (pending.bootstrap) this.pendingAnswer = undefined;
      else if (this.slowEnabled) void this.sendSlow({ t: "answer-received", offerId: pending.id, ms }).catch(() => {});
      if (!answer.value.parallel && !this.legacyStarted && this.acceptVersion(answer.value)) {
        this.legacyStarted = true;
        await this.hello(this.sendSlow);
        await this.sendSlow({ t: "ws-open", id: this.socket });
      }
    };
    const readDown = async () => {
      if (!this.slowEnabled) return;
      const down = await this.mailbox.read("down", head);
      if (!down || !current() || !this.slowEnabled || down.value.session !== queue.session) return;
      if (down.value.retired) this.retire();
      else if (down.value.restart && !this.direct) this.goOffline(true);
      else if (queue.receive(down.value, (frame) => this.receive(frame))) {
        this.lastDown = Date.now();
        this.lastSlowUpdate = this.lastDown;
        this.budgetLimited = down.value.budgetLimited === true;
        if (queue.pending && queue.next > this.published) this.flush();
        this.ping();
        if (down.value.more && this.slowEnabled) await this.writePresence();
      }
      this.mailbox.accept(down);
      this.save();
    };
    await Promise.all([readAnswer(), readDown()]);
    if (current() && this.pendingAnswer === pending) this.etag = changed.etag;
  }

  private readonly sendSlow: SendFrame = async (frame) => {
    this.queue.push(frame);
    this.flush(75);
  };

  private async writePresence() {
    await this.mailbox.write("presence", { visible: this.visible, session: this.session, ack: this.queue.received });
    this.presence = Date.now();
  }

  private flush(ms = 0) {
    if (this.flushTimer || this.flushing || this.abort.signal.aborted) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      if (!this.slowEnabled || this.abort.signal.aborted) return;
      const queue = this.queue;
      const batch = queue.batch();
      if (!batch.frames.length) return;
      const end = queue.next;
      this.flushing = true;
      void this.mailbox.write("up", batch).then(() => {
        this.flushing = false;
        if (this.queue !== queue) { this.flush(); return; }
        this.published = batch.start + batch.frames.length;
        // Both files may have changed since the last ref check.
        this.etag = undefined;
        this.pollWake?.();
        if (queue.next > end || (queue.acknowledged >= this.published - 1 && queue.next > this.published)) this.flush();
      }, (error: unknown) => {
        this.flushing = false;
        if (error instanceof SignalError && error.status === 401) { this.status("auth"); return; }
        const delay = error instanceof SignalError && error.retryAt ? error.retryAt - Date.now() : this.budget.batching();
        this.flush(Math.max(1000, Math.min(60_000, delay)));
      });
    }, ms);
  }
}

function newer(remote: string, current: string) {
  const other = remote.split(".").map(Number);
  for (const [index, value] of current.split(".").map(Number).entries()) {
    const compared = other[index] ?? 0;
    if (compared !== value) return compared > value;
  }
  return false;
}
