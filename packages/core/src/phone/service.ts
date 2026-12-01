import { hostname } from "node:os";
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
import { Mailbox, SlowQueue, type Cursors } from "./mailbox.ts";
import { SlowEvents } from "./slow-events.ts";
import {
  base64url, branchFor, DEFAULT_PWA, encodeText, PHONE_PROTO, randomId, SIGNAL_REPO, STUN, validId, validRepo,
  type Attempt, type Connection, type Offer, type Pairing, type Signal,
} from "./protocol.ts";

const PAIR_MS = 300_000;
const PRESENT_MS = 180_000;
const REPO_URL = "https://github.com/new?name=youhaness-signal&visibility=private&description=Youhaness%20phone%20connection";
const SIGN_IN_URL = "https://github.com/login/device";
const VAPID_SUBJECT = "https://github.com/magister1318/youhaides";

interface Device {
  id: string; key: string; name: string; pairedAt: number; pendingUntil?: number; renamed?: boolean;
  lastSeen?: number; connection?: Connection; notifications: boolean; hideContent: boolean;
  subscription?: webPush.PushSubscription; cursors: Cursors; slowSession?: string;
}
interface State {
  pcId: string; repo?: string; repoStep?: boolean; credential?: Credential; verified?: boolean; base?: string;
  devices: Device[]; removed: string[]; attempts: Attempt[]; vapid?: webPush.VapidKeys; writes: number[]; collected?: number;
}
interface Live {
  mail: Mailbox; head?: string; lastTraffic: number; visible: boolean; presence: number; connected?: Connection;
  direct?: { stop: AbortController; bridge: TunnelBridge; send: ReturnType<typeof rtcWriter> };
  candidate?: AbortController;
  slow?: { bridge: TunnelBridge; queue: SlowQueue; lastWrite: number; changed: SlowEvents; observed: number; sentNext: number };
  offer?: Signal<"offer">;
  deadline?: number;
  recoverySent?: boolean;
}
export interface PhoneStatus {
  configured: boolean; repo?: string; repoReady: boolean; signedIn: boolean; verified: boolean; active: number;
  code?: DeviceCode; error?: string; repoUrl: string; installUrl: string; signinUrl: string; pwaUrl: string;
  devices: Array<{ id: string; name: string; pairedAt: number; lastSeen?: number; connection?: Connection;
    notifications: boolean; hideContent: boolean; connected?: Connection; pending: boolean }>;
  attempts: Attempt[];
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
    cli?: () => Promise<string | undefined>; testRtc?: boolean; sendPush?: typeof webPush.sendNotification;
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
  }

  start(port: number) {
    this.port = port;
    this.running = true;
    this.options.orch.on("event", this.onEvent);
    this.options.orch.on("phoneNotice", this.onNotice);
    this.activate();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.login?.abort();
    this.options.orch.off("event", this.onEvent);
    this.options.orch.off("phoneNotice", this.onNotice);
    for (const live of this.live.values()) this.close(live);
  }

  status(): PhoneStatus {
    return {
      configured: this.configured, repo: this.state.repo, repoReady: !!this.state.repoStep, signedIn: !!this.state.credential,
      verified: !!this.state.verified, active: [...this.live.values()].filter((l) => l.connected && this.present(l)).length,
      code: this.code, error: this.error, repoUrl: REPO_URL, signinUrl: SIGN_IN_URL,
      installUrl: `https://github.com/apps/${this.slug}/installations/new`, pwaUrl: this.pwa,
      devices: this.state.devices.filter((d) => !d.pendingUntil || d.pendingUntil > Date.now()).map((d) => ({
        id: d.id, name: d.name, pairedAt: d.pairedAt, lastSeen: d.lastSeen, connection: d.connection,
        notifications: d.notifications, hideContent: d.hideContent, pending: !!d.pendingUntil, connected: this.live.get(d.id)?.connected,
      })),
      attempts: this.state.attempts,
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
    this.schedule(0);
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
        if (!live.offer && !live.recoverySent && device.connection === "slow" && validId(device.slowSession)
          && now - (device.lastSeen ?? 0) < PRESENT_MS) {
          await live.mail.write("down", { frames: [], session: device.slowSession, start: 1, ack: 0, restart: true });
          live.recoverySent = true;
        }
        if (live.deadline && now >= live.deadline) {
          this.attempt(device, live.offer!.value, live.connected === "slow" ? "slow" : "failed");
          live.deadline = undefined;
        }
        if (live.connected === "slow" && now - live.presence > PRESENT_MS) {
          live.connected = undefined;
        }
        if (live.slow && live.visible && now - live.presence <= PRESENT_MS) await this.flush(device, live);
      }
      if (this.state.devices.some((d) => d.pendingUntil || now - (d.lastSeen ?? 0) < 600_000)) next = 3000;
      else next = 15_000;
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
      await this.offer(device, live, offer);
      live.mail.accept(offer);
      this.persist();
    }
    if (presence && presence.ts >= Date.now() - PRESENT_MS && presence.value.session === live.offer?.value.session) {
      live.visible = presence.value.visible === true;
      if (live.visible) live.presence = Date.now();
      device.lastSeen = Date.now();
      live.slow?.queue.acknowledge(presence.value.ack);
      live.mail.accept(presence);
      this.persist();
    }
    if (!up || up.ts <= Date.now() - PRESENT_MS || up.value.session !== live.offer?.value.session || live.connected === "direct") return;
    if (!live.slow) this.createSlow(device, live, up.value.session);
    const slow = live.slow!;
    if (slow.queue.receive(up.value, slow.bridge.receive)) {
      live.mail.accept(up);
      device.slowSession = up.value.session;
      this.seen(device, live, "slow");
      this.persist();
    }
  }

  private async offer(device: Device, live: Live, offer: Signal<"offer">) {
    const value = offer.value;
    if (live.candidate !== live.direct?.stop) live.candidate?.abort();
    if (live.offer?.value.session !== value.session) {
      this.close(live);
      live.presence = Date.now();
      live.visible = true;
    }
    live.offer = offer;
    device.lastSeen = Date.now();
    if (!device.renamed && typeof value.name === "string" && value.name.trim()) device.name = value.name.trim().slice(0, 100);
    const stop = new AbortController();
    live.candidate = stop;
    let sdp: string | undefined;
    if (value.sdp && !value.forceSlow) {
      try { sdp = await answerRtc(value.sdp, (channel, peer) => this.direct(device, live, channel, peer, stop, value), stop.signal, this.options.testRtc); }
      catch { stop.abort(); }
    }
    if (!this.state.devices.includes(device)) { stop.abort(); return; }
    live.deadline = Date.now() + 24_000;
    try { await live.mail.write("answer", { offerId: offer.id, sdp, proto: PHONE_PROTO, version: this.options.version }); }
    catch (error) { stop.abort(); throw error; }
    setTimeout(() => {
      if (live.candidate === stop && live.direct?.stop !== stop) stop.abort();
    }, 18_000).unref();
  }

  private bridge(device: Device, live: Live, send: ReturnType<typeof rtcWriter>, slow: boolean) {
    return new TunnelBridge({ orch: this.options.orch, port: this.port, token: this.options.token, send,
      slow, version: this.options.version, vapid: this.state.vapid?.publicKey,
      onVisible: (visible) => {
        live.visible = visible;
        live.lastTraffic = Date.now();
        if (visible) live.presence = Date.now();
        if (live.lastTraffic - (device.lastSeen ?? 0) > 60_000) {
          device.lastSeen = live.lastTraffic;
          this.persist();
        }
      },
      onPush: (subscription) => {
        if (subscription === null) { delete device.subscription; this.persist(); return; }
        const safe = validatedPush(subscription);
        if (safe) { device.subscription = safe; this.persist(); }
      },
    });
  }

  private direct(device: Device, live: Live, channel: DataChannel, peer: PeerConnection, stop: AbortController, offer: Offer) {
    let bridge: TunnelBridge;
    const send = rtcWriter(channel, stop, (frame) => {
      live.lastTraffic = Date.now();
      bridge.receive(frame);
    });
    bridge = this.bridge(device, live, send, false);
    const start = () => {
      if (stop.signal.aborted || !this.state.devices.includes(device) || live.direct?.stop === stop) return;
      live.direct?.stop.abort();
      live.direct = { stop, bridge, send };
      live.slow?.bridge.close();
      live.slow = undefined;
      this.seen(device, live, "direct");
      const pair = peer.getSelectedCandidatePair();
      const result = pair?.local.address.includes(":") || pair?.remote.address.includes(":") ? "direct-ipv6"
        : pair?.local.type === "host" && pair?.remote.type === "host" ? "direct-host" : "direct-srflx";
      this.attempt(device, offer, result, pair?.local.type, pair?.remote.type);
    };
    stop.signal.addEventListener("abort", () => {
      bridge.close();
      if (live.direct?.stop === stop) {
        live.direct = undefined;
        if (live.connected === "direct") live.connected = undefined;
      }
    }, { once: true });
    channel.onOpen(start);
    if (channel.isOpen()) start();
  }

  private createSlow(device: Device, live: Live, session: string) {
    const queue = new SlowQueue(session);
    const bridge = this.bridge(device, live, async (frame) => { queue.push(frame); }, true);
    live.slow = { queue, bridge, lastWrite: 0, changed: new SlowEvents(), observed: 0, sentNext: 0 };
    live.deadline = undefined;
    this.attempt(device, live.offer!.value, "slow");
  }

  private async flush(device: Device, live: Live) {
    const s = live.slow!;
    const now = Date.now();
    if (s.lastWrite && now - s.lastWrite < this.budget.batching(now)) return;
    if (this.budget.delay(now) || !this.state.devices.includes(device)) return;
    const dirty = s.changed.pending > 0;
    for (const event of s.changed.drain()) s.bridge.publish(event);
    if (dirty) await Promise.resolve();
    if (!dirty && s.queue.next === s.sentNext && s.observed === s.queue.received && now - s.lastWrite < 60_000) return;
    const batch = s.queue.batch();
    await live.mail.write("down", batch);
    s.lastWrite = Date.now();
    s.observed = batch.ack;
    s.sentNext = batch.start + batch.frames.length;
  }

  private readonly onEvent = (event: UiEvent) => {
    if (event.type === "desktopNotice") return;
    for (const live of this.live.values()) {
      const s = live.slow;
      if (!s) continue;
      s.changed.push(event);
      if (s.changed.pending > 2000) {
        s.changed.drain();
        s.changed.push({ type: "snapshot", snapshot: this.options.orch.snapshot() });
      }
    }
  };

  private seen(device: Device, live: Live, connection: Connection) {
    const now = Date.now();
    if (connection === "direct") live.visible = true;
    live.lastTraffic = now;
    live.connected = connection;
    if (connection === "direct") live.deadline = undefined;
    device.connection = connection;
    device.lastSeen = now;
    delete device.pendingUntil;
    this.persist();
  }

  private attempt(device: Device, offer: Offer, result: Attempt["result"], local?: string, remote?: string) {
    const now = Date.now();
    const started = Number(offer.started);
    const network = typeof offer.network === "string" && /^[\w-]{1,24}$/.test(offer.network) ? offer.network : undefined;
    this.state.attempts = [{ at: now, deviceId: device.id, result, setupMs: Number.isFinite(started) ? Math.max(0, Math.min(120_000, now - started)) : 0,
      local, remote, network }, ...this.state.attempts].slice(0, 120);
    this.persist();
  }
  private present(live: Live) {
    return live.visible && (live.connected === "direct" ? Date.now() - live.lastTraffic < 45_000 : Date.now() - live.presence < PRESENT_MS);
  }

  private close(live: Live) {
    live.candidate?.abort();
    live.direct?.stop.abort();
    live.slow?.bridge.close();
    live.slow = undefined;
    live.connected = undefined;
    live.deadline = undefined;
    live.visible = false;
  }

  private async remove(device: Device) {
    const live = this.live.get(device.id);
    if (live) this.close(live);
    this.live.delete(device.id);
    this.state.devices = this.state.devices.filter((d) => d !== device);
    this.state.removed.push(device.id);
    this.persist();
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
