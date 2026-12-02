import { homedir, hostname } from "node:os";
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DataChannel, PeerConnection } from "node-datachannel";
import qrcode from "qrcode";
import * as webPush from "web-push";
import { saveSecret } from "../backup/github-auth.ts";
import { phoneGithubClientId, phoneGithubSlug, phonePwaUrl } from "../githubConfig.ts";
import { t } from "../i18n.ts";
import type { Orchestrator } from "../orchestrator.ts";
import type { DesktopNotice, UiEvent } from "../types.ts";
import { PhoneAuth, type Credential, type DeviceCode } from "./auth.ts";
import { answerRtc, rtcWriter, TunnelBridge } from "./bridge.ts";
import { SignalError, SignalGitHub, WriteBudget } from "./github.ts";
import { startIceDebug } from "./ice-debug.ts";
import { candidateType, countCandidates, markIceState, readIceCandidate, sanitizePhoneIceReport, sdpCandidates, splitIceSdp, type PcIceReport } from "./ice-diagnostics.ts";
import { IcePort } from "./ice-port.ts";
import { installName, validInstall } from "./install.ts";
import { Mailbox, SlowQueue, type Cursors } from "./mailbox.ts";
import { directResult, injectMappedCandidate, sameEndpoint } from "./mapped-candidate.ts";
import type { RouterAddress } from "./router-igd.ts";
import { RouterMapping, type RouterNetwork, type RouterStatus } from "./router-mapping.ts";
import { SlowEvents } from "./slow-events.ts";
import {
  base64url, branchFor, DEFAULT_PWA, DIRECT_ANSWER_WAIT_MS, DIRECT_ICE_MS, encodeText, PHONE_PROTO, randomId, SIGNAL_REPO, STUN, validId, validRepo, wait,
  type Attempt, type Connection, type DirectAttempt, type Frame, type Offer, type Pairing, type PhoneInstall, type Signal,
} from "./protocol.ts";

const PAIR_MS = 300_000;
const PRESENT_MS = 180_000;
const STALE_TAB_MS = 600_000;
const ROUTER_ANSWER_WAIT_MS = 10_000;
const negotiationFrames = new Set(["answer-received", "direct-diagnostics", "direct-candidate"]);
const REPO_URL = "https://github.com/new?name=youhaness-signal&visibility=private&description=Youhaness%20phone%20connection";
const SIGN_IN_URL = "https://github.com/login/device";
const VAPID_SUBJECT = "https://github.com/magister1318/youhaides";

interface Device {
  id: string; key: string; name: string; pairedAt: number; pendingUntil?: number; renamed?: boolean;
  lastSeen?: number; connection?: Connection; notifications: boolean; hideContent: boolean;
  subscription?: webPush.PushSubscription; cursors: Cursors; slowSession?: string;
  install?: PhoneInstall;
}
interface State {
  pcId: string; repo?: string; repoStep?: boolean; credential?: Credential; verified?: boolean; base?: string;
  devices: Device[]; removed: string[]; attempts: Attempt[]; vapid?: webPush.VapidKeys; writes: number[]; collected?: number;
  icePort?: number; autoMap?: boolean;
}
type Screen = Extract<Frame, { t: "screen" }>;
interface Live {
  mail: Mailbox; head?: string; lastTraffic: number; visible: boolean; presence: number; connected?: Connection;
  direct?: { stop: AbortController; bridge: TunnelBridge; send: ReturnType<typeof rtcWriter> };
  candidate?: { stop: AbortController; offerId: string; extend: (ms: number) => void; addCandidate?: (line: string, mid: string) => void;
    markAnswerAck?: () => void; noteFailure?: () => void };
  directAttempts?: Map<string, DirectAttempt>;
  slow?: { bridge: TunnelBridge; queue: SlowQueue; lastWrite: number; changed: SlowEvents; observed: number; sentNext: number;
    urgent: boolean; writing: boolean; timer?: ReturnType<typeof setTimeout>; due?: number; drainUntil?: number };
  offer?: Signal<"offer">;
  retired?: string;
  retiring?: boolean;
  recoverySent?: boolean;
}
export interface PhoneStatus {
  configured: boolean; repo?: string; repoReady: boolean; signedIn: boolean; verified: boolean; active: number;
  code?: DeviceCode; error?: string; repoUrl: string; installUrl: string; signinUrl: string; pwaUrl: string;
  devices: Array<{ id: string; name: string; pairedAt: number; lastSeen?: number; connection?: Connection;
    notifications: boolean; hideContent: boolean; connected?: Connection; pending: boolean; staleTab?: "Safari" | "Browser" }>;
  attempts: Attempt[];
  router: RouterStatus & { enabled: boolean };
}
export interface PairDisplay { deviceId: string; link: string; qr: string; expiresAt: number }

export class PhoneService {
  readonly configured: boolean;
  private readonly file: string;
  private readonly state: State;
  private readonly pwa: string;
  private readonly slug: string;
  private readonly auth: PhoneAuth;
  private readonly budget: WriteBudget;
  private readonly ice: IcePort;
  private readonly router: RouterMapping;
  private readonly live = new Map<string, Live>();
  private api?: SignalGitHub;
  private etag?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private login?: AbortController;
  private code?: DeviceCode;
  private error?: string;
  private port = 0;
  private running = false;
  private polling = false;
  private exclusive = Promise.resolve();
  private checkedAt = 0;
  private refreshAt = 0;
  private protected: boolean;

  constructor(private readonly options: {
    dataDir: string; orch: Orchestrator; token: string; version: string;
    clientId?: string; slug?: string; pwa?: string; fetcher?: typeof fetch;
    cli?: () => Promise<string | undefined>; testRtc?: boolean; testStun?: string; testRouter?: RouterNetwork; sendPush?: typeof webPush.sendNotification;
  }) {
    this.file = join(options.dataDir, "secrets", "phone.json");
    this.protected = existsSync(this.file) && lstatSync(dirname(this.file)).isDirectory() && lstatSync(this.file).isFile();
    this.state = this.protected
      ? JSON.parse(readFileSync(this.file, "utf8")) as State
      : { pcId: randomId(), devices: [], removed: [], attempts: [], writes: [] };
    const clientId = options.clientId ?? phoneGithubClientId;
    this.slug = options.slug ?? phoneGithubSlug;
    this.configured = /^[\w-]{2,100}$/.test(clientId) && /^[a-z0-9-]{1,100}$/.test(this.slug);
    this.pwa = checkedPwa(options.pwa ?? phonePwaUrl ?? DEFAULT_PWA);
    this.budget = new WriteBudget(400, 60, this.state.writes, (writes) => { this.state.writes = writes; this.persist(); });
    this.auth = new PhoneAuth(clientId, this.budget, options.fetcher ?? fetch, options.cli);
    this.ice = new IcePort(this.state.icePort, (port) => { this.state.icePort = port; this.persist(); });
    this.router = new RouterMapping(() => this.ice.open(this.port), options.testRouter);
  }

  start(port: number) {
    this.port = port;
    this.running = true;
    this.options.orch.on("event", this.onEvent);
    this.options.orch.on("phoneNotice", this.onNotice);
    this.activate();
  }

  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.login?.abort();
    this.options.orch.off("event", this.onEvent);
    this.options.orch.off("phoneNotice", this.onNotice);
    for (const live of this.live.values()) this.close(live);
    await this.router.setActive(false);
    await this.ice.close();
  }

  status(): PhoneStatus {
    return {
      configured: this.configured, repo: this.state.repo, repoReady: !!this.state.repoStep, signedIn: !!this.state.credential,
      verified: !!this.state.verified, active: [...this.live.values()].filter((l) => l.connected && this.present(l)).length,
      code: this.code, error: this.error, repoUrl: REPO_URL, signinUrl: SIGN_IN_URL,
      installUrl: `https://github.com/apps/${this.slug}/installations/new`, pwaUrl: this.pwa,
      devices: this.state.devices.filter((d) => !d.pendingUntil || d.pendingUntil > Date.now()).map((d) => ({
        id: d.id, name: this.displayName(d), pairedAt: d.pairedAt, lastSeen: d.lastSeen, connection: d.connection,
        notifications: d.notifications, hideContent: d.hideContent, pending: !!d.pendingUntil, connected: this.live.get(d.id)?.connected,
        staleTab: this.staleTab(d),
      })),
      attempts: this.state.attempts,
      router: { ...this.router.status(), enabled: this.state.autoMap !== false },
    };
  }

  action(action: string, body: Record<string, unknown>): Promise<unknown> {
    const task = this.exclusive.then(() => this.apply(action, body));
    this.exclusive = task.then(() => {}, () => {});
    return task;
  }

  private async apply(action: string, body: Record<string, unknown>) {
    if (!this.configured) throw new Error(t("phone.unconfigured"));
    this.error = undefined;
    if (action === "router" && typeof body.enabled === "boolean") {
      const previous = this.state.autoMap;
      this.state.autoMap = body.enabled;
      try { await this.save(); }
      catch (error) { this.state.autoMap = previous; throw error; }
      const update = this.updateRouter();
      if (!body.enabled) await update;
      return this.status();
    }
    if (action === "repository") {
      const repo = await this.auth.bootstrap();
      if (!repo && body.created !== true) return this.status();
      if (this.state.repo && repo && this.state.repo.toLowerCase() !== repo.toLowerCase()) throw new Error(t("phone.wrong_account"));
      this.state.repo = repo ?? this.state.repo;
      this.state.repoStep = true;
      await this.save();
      return this.status();
    }
    if (action === "signin") {
      if (!this.state.repoStep) throw new Error(t("phone.repo_again"));
      this.login?.abort();
      this.code = undefined;
      const login = new AbortController();
      this.login = login;
      const flow = await this.auth.begin(login.signal);
      this.code = flow.screen;
      void flow.poll().then(async (credential) => {
        const owner = await this.auth.account(credential.token);
        login.signal.throwIfAborted();
        const repo = `${owner}/${SIGNAL_REPO}`;
        if (this.state.repo && this.state.repo.toLowerCase() !== repo.toLowerCase()) throw new Error(t("phone.wrong_account"));
        this.state.repo = repo;
        this.state.credential = credential;
        this.state.verified = false;
        void this.updateRouter();
        this.api = undefined;
        this.refreshAt = 0;
        await this.save();
      }).catch((error: unknown) => {
        if (!login.signal.aborted) this.error = error instanceof SignalError ? t("phone.signin_again") : safeError(error, "phone.signin_again");
      }).finally(() => { if (this.login === login) this.code = undefined; });
      return this.status();
    }
    if (action === "verify") {
      const { credential, repo } = this.state;
      if (!this.state.repoStep || !repo) throw new Error(t("phone.repo_again"));
      if (!credential) throw new Error(t("phone.signin_again"));
      await this.verify(credential, repo);
      const api = this.auth.api(credential.token, repo);
      if (!this.state.base) {
        const info = await api.info();
        this.state.base = await api.emptyBase(info.default_branch);
      }
      await api.ensureBranch("pc", this.state.base);
      this.state.vapid ??= webPush.generateVAPIDKeys();
      this.state.verified = true;
      this.checkedAt = Date.now();
      await this.save();
      this.activate();
      return this.status();
    }
    if (action === "pair") return this.pair();
    if (action === "clear-attempts") {
      this.state.attempts = [];
      this.persist();
      return this.status();
    }
    const device = this.state.devices.find((d) => d.id === body.id);
    if (!device) throw new Error(t("phone.device_missing"));
    if (action === "remove") await this.remove(device);
    else if (action === "device") {
      if (typeof body.name === "string" && body.name.trim()) { device.name = body.name.trim().slice(0, 100); device.renamed = true; }
      if (typeof body.notifications === "boolean") device.notifications = body.notifications;
      if (typeof body.hideContent === "boolean") device.hideContent = body.hideContent;
      this.persist();
    } else throw new Error(t("phone.command_failed"));
    return this.status();
  }

  private async verify(credential: Credential, repo: string) {
    try { await this.auth.verify(credential, repo); }
    catch (error) {
      if (error instanceof SignalError) {
        if (error.status === 401) throw new Error(t("phone.signin_again"));
        if (error.status === 404) throw new Error(t("phone.install_or_repo_again"));
        throw new Error(t(error.retryAt ? "phone.github_wait" : "phone.install_again"));
      }
      throw error;
    }
  }

  private async pair(): Promise<PairDisplay> {
    const { repo, credential, base, pcId } = this.state;
    if (!repo || !credential || !base || !this.api || !this.state.verified) throw new Error(t("phone.install_again"));
    await this.verify(credential, repo);
    for (const old of this.state.devices.filter((d) => d.pendingUntil)) await this.remove(old);
    if (this.state.devices.length >= 8) throw new Error(t("phone.device_limit"));
    const device: Device = {
      id: randomId(), key: base64url(crypto.getRandomValues(new Uint8Array(32))), name: t("phone.new_phone"),
      pairedAt: Date.now(), pendingUntil: Date.now() + PAIR_MS, notifications: true, hideContent: true, cursors: {},
    };
    await this.api.ensureBranch(branchFor(device.id), base);
    const payload: Pairing = { v: 1, repo, token: credential.token, pcId, pcName: hostname().slice(0, 100) || "Youhaness",
      deviceId: device.id, key: device.key, stun: STUN };
    const link = `${this.pwa}#pair=${base64url(encodeText(JSON.stringify(payload)))}`;
    const qr = await qrcode.toDataURL(link, { errorCorrectionLevel: "L", margin: 4, width: 320 });
    this.state.devices.push(device);
    this.persist();
    void this.updateRouter();
    this.schedule(0);
    return { deviceId: device.id, link, qr, expiresAt: device.pendingUntil! };
  }

  private async save() {
    if (this.protected) return this.persist();
    await saveSecret(this.file, this.state, new AbortController().signal);
    this.protected = true;
    this.persist();
  }

  private persist() {
    if (!this.protected) return;
    const temp = this.file + ".next-" + randomId();
    writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600, flag: "wx" });
    renameSync(temp, this.file);
  }

  private activate() {
    const { credential, repo, verified } = this.state;
    if (!this.running || !this.configured || !verified || !credential || !validRepo(repo)) return;
    if (this.api) this.api.token = credential.token;
    else this.api = this.auth.api(credential.token, repo);
    this.etag = undefined;
    void this.updateRouter();
    this.schedule(0);
  }

  private updateRouter() {
    const paired = this.state.devices.some((device) => !device.pendingUntil || device.pendingUntil > Date.now());
    return this.router.setActive(this.running && this.configured && !!this.state.verified && paired &&
      this.state.autoMap !== false && (!this.options.testRtc || !!this.options.testRouter));
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (this.running && this.api) this.timer = setTimeout(() => void this.tick(), ms).unref();
  }

  private async tick() {
    if (!this.api || this.polling) return;
    this.polling = true;
    let next = 3000;
    try {
      const api = this.api;
      const now = Date.now();
      const credential = this.state.credential!;
      if (credential.refresh && credential.expiresAt && credential.expiresAt - now < 20 * 60_000 && now >= this.refreshAt) {
        this.refreshAt = now + 5 * 60_000;
        try {
          const renewed = await this.auth.refresh(credential, new AbortController().signal);
          this.state.credential = renewed;
          api.token = renewed.token;
          this.persist();
          for (const live of this.live.values()) void live.direct?.send({ t: "credential", token: renewed.token }).catch(() => {});
        } catch { this.error = t("phone.signin_again"); }
      }
      if (now - this.checkedAt > 10 * 60_000) {
        try { await this.auth.verify(this.state.credential!, this.state.repo!); }
        catch (error) {
          if (error instanceof SignalError && (error.retryAt || error.status >= 500)) throw error;
          this.error = safeError(error, error instanceof SignalError && error.status === 401 ? "phone.signin_again" : "phone.install_again");
          this.state.verified = false;
          void this.updateRouter();
          this.persist();
          this.api = undefined;
          for (const live of this.live.values()) this.close(live);
          this.live.clear();
          return;
        }
        this.checkedAt = now;
      }
      for (const device of this.state.devices.filter((d) => (d.pendingUntil ?? Infinity) <= now)) await this.remove(device);
      if (this.state.removed.length) await this.deleteBranch(this.state.removed[0]!);
      const changes = await api.refs("d-", this.etag);
      if (changes) {
        await Promise.all(changes.refs.map(async ({ ref, object }) => {
          const id = /^refs\/heads\/d-([\w-]{22})$/.exec(ref)?.[1];
          const device = this.state.devices.find((d) => d.id === id);
          if (!device) return;
          const live = this.getLive(device, api);
          if (live.head !== object.sha) {
            await this.read(device, live, object.sha);
            live.head = object.sha;
          }
        }));
        this.etag = changes.etag;
      }
      for (const device of this.state.devices) {
        const live = this.live.get(device.id);
        if (!live) continue;
        if (this.replacedByStandalone(device)) {
          await this.retire(device, live);
          continue;
        }
        if (!live.offer && !live.recoverySent && device.connection === "slow" && validId(device.slowSession)
          && now - (device.lastSeen ?? 0) < PRESENT_MS) {
          await live.mail.write("down", { frames: [], session: device.slowSession, start: 1, ack: 0, restart: true });
          live.recoverySent = true;
        }
        if (live.connected === "slow" && now - live.presence > PRESENT_MS) {
          live.connected = undefined;
        }
        if (live.slow?.drainUntil && now >= live.slow.drainUntil) this.closeSlow(live);
        if (live.slow && (live.slow.drainUntil || this.present(live))) this.scheduleFlush(device, live);
      }
      if (!this.state.devices.length) next = 15_000;
      if (now - (this.state.collected ?? 0) > 3_600_000 && !this.state.devices.some((d) => d.pendingUntil)) {
        this.state.collected = now;
        this.persist();
        // The branch can contain another PC's paths. Retain its subtree.
        await api.collect("pc", (path) => !path.startsWith(this.state.pcId + "/") ||
          this.state.devices.some((d) => path.startsWith(`${this.state.pcId}/${d.id}/`)));
      }
    } catch (error) {
      next = error instanceof SignalError && error.retryAt ? Math.max(3000, Math.min(60_000, error.retryAt - Date.now())) : 5000;
    } finally {
      this.polling = false;
      this.schedule(next);
    }
  }

  private getLive(device: Device, api: SignalGitHub): Live {
    const found = this.live.get(device.id);
    if (found) return found;
    const live = { mail: new Mailbox(api, device.key, this.state.pcId, device.id, device.cursors, "pc", "pc"),
      visible: false, presence: 0, lastTraffic: 0 };
    this.live.set(device.id, live);
    return live;
  }

  private async read(device: Device, live: Live, head: string) {
    const [offer, presence, up] = await Promise.all([
      live.mail.read("offer", head), live.mail.read("presence", head), live.mail.read("up", head),
    ]);
    if (!this.state.devices.includes(device)) return;
    if (offer && validId(offer.value.session) && typeof offer.value.sdp === "string" && offer.value.sdp.length < 100_000) {
      this.offer(device, live, offer);
      live.mail.accept(offer);
      this.persist();
    }
    if (this.replacedByStandalone(device)) {
      await this.retire(device, live);
      return;
    }
    if (presence && presence.ts >= Date.now() - PRESENT_MS && presence.value.session === live.offer?.value.session) {
      if (live.connected !== "direct") this.visibility(device, live, presence.value.visible === true);
      if (live.slow) {
        const { queue, sentNext } = live.slow;
        const more = queue.next > sentNext && presence.value.ack === sentNext - 1;
        queue.acknowledge(presence.value.ack);
        if (more) this.scheduleFlush(device, live, true);
      }
      live.mail.accept(presence);
      this.persist();
    }
    if (!up || up.ts <= Date.now() - PRESENT_MS || up.value.session !== live.offer?.value.session ||
      (live.connected === "direct" && !live.slow?.drainUntil)) return;
    if (!live.slow) this.createSlow(device, live, up.value.session);
    const slow = live.slow!;
    if (slow.queue.receive(up.value, slow.bridge.receive)) {
      live.mail.accept(up);
      // Negotiation frames can arrive before the phone has opened either workspace.
      if (live.connected !== "direct" && up.value.frames.some((frame) => frame && !negotiationFrames.has(frame.t))) this.seen(device, live, "slow");
      this.scheduleFlush(device, live);
      this.persist();
    }
  }

  private offer(device: Device, live: Live, offer: Signal<"offer">) {
    const value = offer.value;
    const fresh = live.offer?.value.session !== value.session;
    if (fresh) {
      this.close(live);
      live.directAttempts = undefined;
      live.retired = undefined;
    }
    live.offer = offer;
    if (validInstall(value.install)) device.install = value.install;
    if (!device.renamed && typeof value.name === "string" && value.name.trim()) device.name = value.name.trim().slice(0, 100);
    if (this.replacedByStandalone(device)) return;
    device.lastSeen = Date.now();
    const setup = value.setup && validId(value.setup.socket) && typeof value.setup.version === "string" && value.setup.version.length < 32
      ? value.setup : undefined;
    if (fresh) {
      this.visibility(device, live, setup?.visible ?? true);
      if (setup) {
        this.createSlow(device, live, value.session);
        const slow = live.slow!;
        slow.bridge.receive({ t: "hello", proto: value.proto, version: setup.version });
        slow.bridge.receive({ t: "ws-open", id: setup.socket });
        this.scheduleFlush(device, live, true);
      }
    }
    if (setup && !value.sdp) return;
    if (live.connected === "direct") return;
    live.candidate?.stop.abort();
    void this.answer(device, live, offer, !!setup);
  }

  private async answer(device: Device, live: Live, offer: Signal<"offer">, parallel: boolean) {
    const value = offer.value;
    const stop = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    const extend = (ms: number) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        if (live.direct?.stop !== stop || (parallel && live.connected !== "direct")) stop.abort();
      }, ms).unref();
    };
    const answerWindow = DIRECT_ANSWER_WAIT_MS + DIRECT_ICE_MS;
    const pending: NonNullable<Live["candidate"]> = live.candidate = { stop, offerId: offer.id, extend };
    extend(answerWindow);
    stop.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    let sdp: string | undefined;
    let diagnostic: DirectAttempt | undefined;
    let publishLocalCandidates: (() => void) | undefined;
    if (value.sdp && !value.forceSlow) {
      const started = performance.now();
      const attempts = live.directAttempts ??= new Map();
      const iceDirectory = this.options.testRtc ? this.options.dataDir : join(homedir(), ".youhaness");
      const passiveIce = existsSync(join(iceDirectory, "ice-passive"));
      // Keep ICE credentials and let libjuice learn the remote endpoint from an authenticated Binding request.
      const offerSdp = passiveIce ? splitIceSdp(value.sdp).description : value.sdp;
      const remote = sdpCandidates(offerSdp);
      const local = new Map<string, NonNullable<ReturnType<typeof readIceCandidate>>>();
      const pc: PcIceReport = { connection: [], localCandidates: countCandidates([]), remoteCandidates: countCandidates(remote),
        remotePrflxObserved: false };
      pending.markAnswerAck = () => { pc.answerAckMs = Math.round(performance.now() - started); };
      const record: DirectAttempt = { mappedCandidate: false, pcIce: [], pc };
      diagnostic = record;
      attempts.set(offer.id, record);
      if (attempts.size > 8) attempts.delete(attempts.keys().next().value!);
      const gatherLocal = (candidate: NonNullable<ReturnType<typeof readIceCandidate>>) => {
        local.set(`${candidate.protocol}|${candidate.address}|${candidate.port}|${candidate.type}`, candidate);
        pc.localCandidates = countCandidates(local.values());
      };
      let peer: PeerConnection | undefined;
      const selected = (failure: boolean) => {
        let pair;
        try { pair = peer?.getSelectedCandidatePair(); } catch { /* native peer already gone */ }
        if (pair) {
          pc.selectedPair = { localType: candidateType(pair.local.type), remoteType: candidateType(pair.remote.type) };
          if (pc.selectedPair.remoteType === "prflx") {
            pc.remotePrflxObserved = true;
            if (!remote.some((entry) => entry.type === "prflx" && entry.address === pair.remote.address && entry.port === pair.remote.port)) {
              const parsed = readIceCandidate(pair.remote.candidate);
              if (parsed) remote.push(parsed);
              pc.remoteCandidates = countCandidates(remote);
            }
          }
        }
        if (failure && pc.selectedPairAtFailure === undefined) pc.selectedPairAtFailure = pair ? pc.selectedPair! : null;
      };
      pending.noteFailure = () => selected(true);
      const offerMids = new Set([...value.sdp.matchAll(/^a=mid:(\S+)\s*$/gm)].map((match) => match[1]));
      let advertised: RouterAddress | undefined;
      let gatheringComplete = false;
      let answerPublished = false;
      let answerMedia: ReturnType<typeof splitIceSdp>["media"] = [];
      const localEvents = new Map<string, { candidate: string; mid: string }>();
      const flushLocal = () => {
        const slow = live.slow;
        if (!answerPublished || !slow || live.offer !== offer || stop.signal.aborted || live.connected === "direct") return;
        let queued = false;
        const queue = (candidate: string, mid: string) => {
          slow.queue.push({ t: "direct-candidate", offerId: offer.id, candidate, mid });
          queued = true;
        };
        for (const { candidate, mid } of localEvents.values()) {
          const section = answerMedia.find((entry) => entry.sdpMid === mid);
          if (!section || section.complete || section.candidates.includes(candidate)) continue;
          const parsed = readIceCandidate(candidate);
          if (parsed?.type !== "srflx" || !sameEndpoint(parsed, advertised)) {
            section.candidates.push(candidate);
            queue(candidate, mid);
          }
        }
        localEvents.clear();
        if (gatheringComplete) for (const section of answerMedia) {
          if (section.complete || section.sdpMid === null) continue;
          section.complete = true;
          queue("", section.sdpMid);
        }
        if (queued) this.scheduleFlush(device, live, true);
      };
      const late: { line: string; mid: string; candidate: NonNullable<ReturnType<typeof readIceCandidate>> }[] = [];
      const lateKeys = new Set<string>();
      const addLate = () => {
        if (!peer || stop.signal.aborted) return;
        for (const { line, mid, candidate } of late.splice(0)) {
          try {
            peer.addRemoteCandidate(line, mid);
            remote.push(candidate);
          } catch { /* candidate unsupported by the native peer */ }
        }
        pc.remoteCandidates = countCandidates(remote);
        this.saveDirectAttempts(device, live, value);
      };
      pending.addCandidate = (line, mid) => {
        if (passiveIce || stop.signal.aborted || !offerMids.has(mid) || lateKeys.size >= 32 || lateKeys.has(line)) return;
        const parsed = readIceCandidate(line);
        if (!parsed || parsed.component !== 1 || !["udp", "tcp"].includes(parsed.protocol) || parsed.port < 1 || parsed.port > 65535) return;
        lateKeys.add(line);
        late.push({ line, mid, candidate: parsed });
        addLate();
      };
      stop.signal.addEventListener("abort", () => {
        if (peer) {
          if (pc.selectedPairAtFailure === undefined && live.connected !== "direct") selected(true);
          const elapsed = performance.now() - started;
          markIceState(record.pcIce, "closed", elapsed, true);
          markIceState(pc.connection, "closed", elapsed, false);
        }
        this.saveDirectAttempts(device, live, value, live.connected !== "direct" && !record.phone);
      }, { once: true });
      try {
        const debug = await startIceDebug(stop.signal, iceDirectory, passiveIce);
        stop.signal.throwIfAborted();
        const port = await this.ice.open(this.port);
        debug?.muxPort(port);
        [sdp] = await Promise.all([
          answerRtc(offerSdp, (channel, peer) => {
            debug?.connected();
            selected(false);
            this.direct(device, live, channel, peer, stop, value, parallel, advertised);
          },
            stop.signal, { localTest: this.options.testRtc, testStun: this.options.testStun, port, onGatheringComplete: () => {
              gatheringComplete = true;
              if (stop.signal.aborted) return;
              const latest = peer?.localDescription()?.sdp;
              if (latest) for (const { sdpMid: mid, candidates } of splitIceSdp(latest).media) {
                if (mid !== null) for (const candidate of candidates) localEvents.set(`${mid}\0${candidate}`, { candidate, mid });
              }
              flushLocal();
            }, onPeer: (native) => {
              peer = native;
              const onState = (state: string, ice: boolean) => {
                if (stop.signal.aborted) return;
                if (state === "connected" || state === "completed" || state === "failed") selected(state === "failed");
                if (markIceState(ice ? record.pcIce : pc.connection, state, performance.now() - started, ice)) {
                  this.saveDirectAttempts(device, live, value);
                }
              };
              onState(native.state(), false);
              onState(native.iceState(), true);
              native.onStateChange((state) => onState(state, false));
              native.onIceStateChange((state) => onState(state, true));
              native.onLocalCandidate((line, mid) => {
                const parsed = readIceCandidate(line);
                if (!parsed) return;
                gatherLocal(parsed);
                const candidate = line.startsWith("a=") ? line.slice(2) : line;
                localEvents.set(`${mid}\0${candidate}`, { candidate, mid });
                flushLocal();
              });
              if (late.length) queueMicrotask(addLate);
            } }),
          port && this.router.status().state === "checking"
            ? Promise.race([this.updateRouter(), wait(ROUTER_ANSWER_WAIT_MS, stop.signal)]) : undefined,
        ]);
        // A simultaneous router check may have outlasted the initial ICE gathering wait.
        sdp = peer?.localDescription()?.sdp ?? sdp;
        for (const candidate of sdpCandidates(sdp)) gatherLocal(candidate);
        const candidate = this.router.candidate;
        if (candidate && port === candidate.internalPort) {
          const mapped = injectMappedCandidate(sdp, candidate, port, candidate.internalAddress);
          if (mapped !== sdp) {
            advertised = candidate;
            debug?.mappedPort(candidate.port);
          }
          sdp = mapped;
        }
        answerMedia = splitIceSdp(sdp).media;
        publishLocalCandidates = () => { answerPublished = true; flushLocal(); };
        record.mappedCandidate = !!advertised;
        this.saveDirectAttempts(device, live, value);
      } catch { /* unavailable direct path */ }
    }
    if (stop.signal.aborted || live.offer !== offer || !this.state.devices.includes(device)) return;
    try {
      await live.mail.write("answer", { offerId: offer.id, sdp, proto: PHONE_PROTO, version: this.options.version, parallel });
      publishLocalCandidates?.();
    } catch { stop.abort(); }
    if (!sdp) stop.abort();
    else if (!stop.signal.aborted && diagnostic?.answerReceivedMs === undefined) extend(answerWindow);
  }

  private saveDirectAttempts(device: Device, live: Live, offer: Offer, failed = false) {
    if (!this.state.devices.includes(device) || live.offer?.value.session !== offer.session || !live.directAttempts) return;
    const row = this.state.attempts.find((entry) => entry.deviceId === device.id && entry.session === offer.session);
    if (row) {
      row.directAttempts = [...live.directAttempts.values()];
      this.persist();
    } else if (failed) this.attempt(device, offer, "failed");
  }

  private bridge(device: Device, live: Live, send: ReturnType<typeof rtcWriter>, slow: boolean, onScreen: (screen: Screen) => void) {
    return new TunnelBridge({ orch: this.options.orch, port: this.port, token: this.options.token, send,
      slow, version: this.options.version, vapid: this.state.vapid?.publicKey, onScreen,
      onAnswerReceived: ({ offerId, ms }) => {
        if (!validId(offerId) || !Number.isSafeInteger(ms) || ms < 0 || !live.offer) return;
        const entry = live.directAttempts?.get(offerId);
        if (!entry || entry.answerReceivedMs !== undefined) return;
        entry.answerReceivedMs = ms;
        if (live.candidate?.offerId === offerId && !live.candidate.stop.signal.aborted) {
          live.candidate.markAnswerAck?.();
          live.candidate.extend(DIRECT_ICE_MS + 5000);
        }
        this.saveDirectAttempts(device, live, live.offer.value);
      },
      onDirectDiagnostics: ({ offerId, report }) => {
        if (!validId(offerId) || !live.offer) return;
        const entry = live.directAttempts?.get(offerId);
        const safe = sanitizePhoneIceReport(report);
        if (!entry || !safe || entry.phone) return;
        entry.phone = safe;
        if (safe.outcome !== "connected" && live.candidate?.offerId === offerId && live.connected !== "direct") live.candidate.noteFailure?.();
        this.saveDirectAttempts(device, live, live.offer.value, safe.outcome !== "connected");
      },
      onDirectCandidate: ({ offerId, candidate, mid }) => {
        if (slow && live.candidate?.offerId === offerId && typeof candidate === "string" && candidate.length <= 1024 &&
          !/[\r\n\0]/.test(candidate) && typeof mid === "string" && mid.length <= 80) {
          live.candidate.addCandidate?.(candidate, mid);
        }
      },
      resumeThreads: () => live.slow?.bridge.viewedThreads,
      onVisible: (visible) => {
        if ((slow && live.connected === "direct") || (!slow && live.connected !== "direct")) return;
        this.visibility(device, live, visible);
        if (slow && visible) this.scheduleFlush(device, live);
      },
      onPush: (subscription) => {
        if (subscription === null) { delete device.subscription; this.persist(); return; }
        const safe = validatedPush(subscription);
        if (safe) { device.subscription = safe; this.persist(); }
      },
    });
  }

  private direct(device: Device, live: Live, channel: DataChannel, peer: PeerConnection, stop: AbortController, offer: Offer,
    parallel: boolean, advertised?: RouterAddress) {
    let bridge: TunnelBridge;
    let visible = live.visible;
    const channelStop = new AbortController();
    const send = rtcWriter(channel, channelStop, (frame) => {
      if (frame.t === "visibility") visible = frame.visible === true;
      if (live.connected === "direct") live.lastTraffic = Date.now();
      bridge.receive(frame);
    });
    const promote = (screen?: Screen) => {
      if (stop.signal.aborted || live.direct?.stop !== stop || !this.state.devices.includes(device)) return;
      if (this.replacedByStandalone(device)) { void this.retire(device, live).catch(() => {}); return; }
      if (live.slow) {
        if (parallel) {
          live.slow.drainUntil = Date.now() + 12_000;
          live.slow.changed.drain();
          this.scheduleFlush(device, live);
        } else this.closeSlow(live);
      }
      this.visibility(device, live, visible);
      this.seen(device, live, "direct");
      const pair = peer.getSelectedCandidatePair();
      const result = directResult(pair, advertised, screen?.mapped === true ? advertised : screen?.remote, this.router.candidate);
      this.attempt(device, offer, result, screen, pair?.local.type, pair?.remote.type);
    };
    bridge = this.bridge(device, live, send, false, promote);
    const start = () => {
      if (stop.signal.aborted || channelStop.signal.aborted || !this.state.devices.includes(device) || live.direct?.stop === stop) return;
      live.direct?.stop.abort();
      live.direct = { stop, bridge, send };
      if (!parallel) promote();
    };
    stop.signal.addEventListener("abort", () => channelStop.abort(), { once: true });
    channelStop.signal.addEventListener("abort", () => {
      bridge.close();
      if (live.direct?.stop === stop) {
        live.direct = undefined;
        if (live.connected === "direct") {
          live.connected = undefined;
          stop.abort();
        }
      }
    }, { once: true });
    channel.onOpen(start);
    if (channel.isOpen()) start();
  }

  private createSlow(device: Device, live: Live, session: string) {
    const queue = new SlowQueue(session);
    const initial = live.offer!.value;
    const bridge = this.bridge(device, live, async (frame) => {
      if (live.slow?.queue !== queue) return;
      queue.push(frame);
      this.scheduleFlush(device, live);
    }, true, (screen) => this.attempt(device, initial, "slow", screen));
    live.slow = { queue, bridge, lastWrite: 0, changed: new SlowEvents(this.options.orch.store.threads),
      observed: 0, sentNext: 1, urgent: true, writing: false };
    device.slowSession = session;
    if (!initial.setup) this.attempt(device, initial, "slow");
  }

  private scheduleFlush(device: Device, live: Live, urgent = false) {
    const s = live.slow;
    if (!s || (!s.drainUntil && !this.present(live))) return;
    s.urgent ||= urgent;
    if (s.writing) return;
    const now = Date.now();
    if (!s.urgent && !s.changed.pending && s.queue.next === s.sentNext && s.observed === s.queue.received && now - s.lastWrite < 60_000) return;
    const interval = s.urgent ? 0 : this.budget.slowBatching(s.changed.streaming, now);
    const delay = Math.max(0, this.budget.delay(now), (this.api?.retryAt ?? 0) - now, s.lastWrite + interval - now);
    const due = now + delay;
    if (s.timer && s.due! <= due) return;
    clearTimeout(s.timer);
    s.due = due;
    s.timer = setTimeout(() => {
      s.timer = undefined;
      void this.flush(device, live, s);
    }, delay).unref();
  }

  private async flush(device: Device, live: Live, s: NonNullable<Live["slow"]>) {
    if (live.slow !== s || !this.state.devices.includes(device) || (!s.drainUntil && !this.present(live))) return;
    const now = Date.now();
    if (this.budget.delay(now) || (this.api?.retryAt ?? 0) > now ||
      (!s.urgent && now - s.lastWrite < this.budget.slowBatching(s.changed.streaming, now))) {
      this.scheduleFlush(device, live);
      return;
    }
    s.writing = true;
    s.urgent = false;
    try {
      for (const event of s.changed.drain()) s.bridge.publish(event);
      await s.bridge.idle();
      if (live.slow !== s) return;
      const batch = s.queue.batch();
      batch.budgetLimited = this.budget.slowBatching(true) === 10_000;
      await live.mail.write("down", batch);
      s.lastWrite = Date.now();
      s.observed = batch.ack;
      s.sentNext = batch.start + batch.frames.length;
    } catch {
      s.lastWrite = Date.now();
    } finally {
      s.writing = false;
      this.scheduleFlush(device, live);
    }
  }

  private readonly onEvent = (event: UiEvent) => {
    if (event.type === "desktopNotice") return;
    for (const device of this.state.devices) {
      const live = this.live.get(device.id);
      const s = live?.slow;
      if (!live || !s || s.drainUntil) continue;
      const urgent = s.changed.push(event);
      if (s.changed.pending > 2000) {
        s.changed.drain();
        s.changed.push({ type: "snapshot", snapshot: this.options.orch.snapshot() });
      }
      this.scheduleFlush(device, live, urgent);
    }
  };

  private visibility(device: Device, live: Live, visible: boolean) {
    live.visible = visible;
    live.lastTraffic = Date.now();
    if (visible) live.presence = live.lastTraffic;
    if (live.lastTraffic - (device.lastSeen ?? 0) > 60_000) {
      device.lastSeen = live.lastTraffic;
      this.persist();
    }
  }

  private seen(device: Device, live: Live, connection: Connection) {
    live.lastTraffic = Date.now();
    live.connected = connection;
    device.connection = connection;
    device.lastSeen = live.lastTraffic;
    delete device.pendingUntil;
    this.persist();
    if (!device.install?.standalone || !this.present(live)) return;
    for (const other of this.state.devices) {
      const browser = this.live.get(other.id);
      if (browser?.offer && this.replacedByStandalone(other)) void this.retire(other, browser).catch(() => {});
    }
  }

  private attempt(device: Device, offer: Offer, result: Attempt["result"], screen?: Screen, local?: string, remote?: string) {
    const previous = this.state.attempts.find((entry) => entry.session === offer.session && entry.deviceId === device.id);
    if (previous?.result.startsWith("direct-") && result === "slow") return;
    if (screen && !Number.isSafeInteger(screen.firstScreenMs)) return;
    const now = Date.now();
    const started = Number(offer.started);
    const network = previous?.network ?? (typeof offer.network === "string" && /^[\w-]{1,24}$/.test(offer.network) ? offer.network : "unknown");
    const live = this.live.get(device.id);
    const diagnostics = live?.offer?.value.session === offer.session && live.directAttempts;
    const row: Attempt = { at: previous?.at ?? now, deviceId: device.id, session: offer.session, result,
      local: candidateType(local) === "unknown" ? undefined : local, remote: candidateType(remote) === "unknown" ? undefined : remote,
      network, directAttempts: diagnostics ? [...diagnostics.values()] : previous?.directAttempts };
    if (screen) {
      row.firstScreenMs = previous?.firstScreenMs ?? Math.max(0, screen.firstScreenMs);
      if (result.startsWith("direct-")) row.directMs = Number.isSafeInteger(screen.directMs) ? Math.max(row.firstScreenMs, screen.directMs!) : row.firstScreenMs;
    } else if (Number.isFinite(started)) row.setupMs = Math.max(0, Math.min(120_000, now - started));
    this.state.attempts = [row, ...this.state.attempts.filter((entry) => entry !== previous)].slice(0, 120);
    this.persist();
  }

  private displayName(device: Device) {
    return device.install && !device.renamed
      ? installName(device.install, t("phone.home_screen_app"), t("phone.browser_tab")) : device.name;
  }

  private standaloneFor(device: Device) {
    if (!device.install || device.install.standalone || device.install.platform === "Youhaness") return;
    return this.state.devices.find((other) => {
      const live = this.live.get(other.id);
      return other.install?.standalone && other.install.platform === device.install?.platform &&
        !other.pendingUntil && !!live?.connected && this.present(live);
    });
  }

  private replacedByStandalone(device: Device) {
    const standalone = this.standaloneFor(device);
    if (!standalone || !device.install) return false;
    if (standalone.install?.id === device.install.id) return true;
    // Safari and an iOS home-screen app can have separate storage and install IDs.
    if (device.install.browser !== "Safari" || !["iPhone", "iPad"].includes(device.install.platform)) return false;
    const olderSafari = this.state.devices.filter((other) => other.install?.browser === "Safari" &&
      other.install.platform === device.install?.platform && !other.install.standalone && other.pairedAt <= standalone.pairedAt)
      .sort((a, b) => b.pairedAt - a.pairedAt)[0];
    return device === olderSafari;
  }

  private staleTab(device: Device): "Safari" | "Browser" | undefined {
    if (device.lastSeen && Date.now() - device.lastSeen >= STALE_TAB_MS && this.standaloneFor(device)) {
      return device.install?.browser === "Safari" ? "Safari" : "Browser";
    }
  }

  private async retire(device: Device, live: Live) {
    const session = live.offer?.value.session;
    if (!session || live.retired === session || live.retiring) return;
    live.retiring = true;
    try {
      if (live.direct) await live.direct.send({ t: "retired" }).catch(() => {});
      if (live.offer?.value.session !== session) return;
      this.close(live);
      if (!this.state.devices.includes(device)) return;
      await live.mail.write("down", { frames: [], session, ack: 0, start: 1, retired: true });
      live.retired = session;
    } finally { live.retiring = false; }
  }

  private present(live: Live) {
    return live.visible && (live.connected === "direct" ? Date.now() - live.lastTraffic < 45_000 : Date.now() - live.presence < PRESENT_MS);
  }

  private closeSlow(live: Live) {
    const s = live.slow;
    clearTimeout(s?.timer);
    s?.bridge.close();
    live.slow = undefined;
  }

  private close(live: Live) {
    live.candidate?.stop.abort();
    live.direct?.stop.abort();
    this.closeSlow(live);
    live.connected = undefined;
    live.visible = false;
  }

  private async remove(device: Device) {
    const live = this.live.get(device.id);
    if (live) this.close(live);
    this.live.delete(device.id);
    this.state.devices = this.state.devices.filter((d) => d !== device);
    this.state.removed.push(device.id);
    this.persist();
    await this.updateRouter();
    await this.deleteBranch(device.id).catch(() => {});
  }

  private async deleteBranch(id: string) {
    if (!this.api) return;
    await this.api.removeBranch(branchFor(id));
    this.state.removed = this.state.removed.filter((v) => v !== id);
    this.persist();
  }

  private readonly onNotice = (notice: DesktopNotice) => {
    const keys = this.state.vapid;
    if (!this.configured || !this.state.verified || !keys || notice.kind === "test" || (this.options.testRtc && !this.options.sendPush)) return;
    const thread = this.options.orch.store.thread(notice.thread);
    const project = thread && this.options.orch.store.project(thread.projectId);
    if (!thread || !project) return;
    for (const device of this.state.devices) {
      const subscription = device.subscription;
      const live = this.live.get(device.id);
      if (!device.notifications || !subscription || (live?.connected && this.present(live))) continue;
      const url = new URL(this.pwa);
      url.searchParams.set("pc", this.state.pcId);
      url.searchParams.set("thread", thread.id);
      url.searchParams.set("project", project.id);
      const body = device.hideContent ? project.name : `${project.name} · ${thread.title}\n${notice.body}`;
      void (this.options.sendPush ?? webPush.sendNotification)(subscription, JSON.stringify({
        title: notice.title, body: body.slice(0, 240), url: url.href, tag: `${thread.id}-${notice.kind}`,
      }), { TTL: 300, timeout: 10_000, vapidDetails: { subject: VAPID_SUBJECT, ...keys } }).catch((err: { statusCode?: number }) => {
        if ([404, 410].includes(err.statusCode ?? 0) && device.subscription === subscription) {
          delete device.subscription;
          this.persist();
        }
      });
    }
  };
}

function checkedPwa(input: string): string {
  try {
    const url = new URL(input);
    if ((url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
      && !url.username && !url.password && !url.search && !url.hash) {
      if (!url.pathname.endsWith("/")) url.pathname += "/";
      return url.href;
    }
  } catch { /* invalid URL */ }
  return DEFAULT_PWA;
}

export function validatedPush(value: unknown): webPush.PushSubscription | undefined {
  try {
    const sub = value as webPush.PushSubscription;
    const u = new URL(sub.endpoint);
    if (sub.endpoint.length > 2048 || u.protocol !== "https:" || u.port || u.username || u.password || u.hash ||
      !["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(u.hostname) && !u.hostname.endsWith(".push.apple.com")) return;
    if (!/^[\w-]{87}$/.test(sub.keys.p256dh) || !/^[\w-]{22}$/.test(sub.keys.auth)) return;
    return { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
  } catch { return; }
}

function safeError(error: unknown, fallback: "phone.install_again" | "phone.signin_again") {
  for (const key of ["phone.wrong_account", "phone.private_repo", "phone.install_again", "phone.signin_again"] as const) {
    if (error instanceof Error && error.message === t(key)) return error.message;
  }
  return t(fallback);
}
