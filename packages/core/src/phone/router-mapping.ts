import { discoverIgd, mapIgd, type RouterLease, type RouterResult } from "./router-igd.ts";
import { mapNatPmp, mapPcp } from "./router-pmp.ts";
import { routerRoute, type RouterRoute } from "./router-route.ts";

export interface RouterStatus {
  state: "idle" | "checking" | "mapped" | "unsupported" | "double-nat";
  externalPort?: number;
  publicNetwork?: boolean;
}

export interface RouterNetwork {
  route: typeof routerRoute;
  map: (route: RouterRoute, port: number, signal: AbortSignal) => Promise<RouterResult>;
}

async function mapRouter(route: RouterRoute, port: number, signal: AbortSignal): Promise<RouterResult> {
  const upnp = await mapIgd(route, port, await discoverIgd(route, signal), signal);
  if (upnp) return upnp;
  signal.throwIfAborted();
  const pmp = await mapNatPmp(route, port, signal).catch(() => undefined);
  if (pmp) return pmp;
  return mapPcp(route, port, signal);
}

const CHECK_MS = 60_000;

export class RouterMapping {
  private run?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private task = Promise.resolve();
  private lease?: RouterLease;
  private internalPort?: number;
  private route?: RouterRoute;
  private expiresAt = 0;
  private renewAt = 0;
  private state: RouterStatus["state"] = "idle";

  constructor(private readonly icePort: () => Promise<number | undefined>, private readonly network: RouterNetwork = {
    route: routerRoute, map: mapRouter,
  }) {}

  get candidate() {
    if (this.run && this.state === "mapped" && this.lease && this.internalPort && this.route && Date.now() < this.expiresAt) {
      return { address: this.lease.address, port: this.lease.port, internalPort: this.internalPort, internalAddress: this.route.address };
    }
  }

  status(): RouterStatus {
    const candidate = this.candidate;
    return { state: this.state === "mapped" && !candidate ? "checking" : this.state,
      externalPort: candidate?.port, publicNetwork: this.route?.publicNetwork };
  }

  setActive(active: boolean) {
    if (active === !!this.run) return this.task;
    if (!active) {
      this.run?.abort();
      this.run = undefined;
      clearTimeout(this.timer);
      this.state = "idle";
      this.task = this.task.then(() => this.remove());
      return this.task;
    }
    const run = this.run = new AbortController();
    this.state = "checking";
    return this.queue(run);
  }

  private queue(run: AbortController) {
    this.task = this.task.then(async () => {
      if (run.signal.aborted) return;
      await this.check(run.signal).catch(() => { if (!run.signal.aborted) this.state = "unsupported"; });
      if (run.signal.aborted) return;
      const next = this.lease ? Math.min(CHECK_MS, Math.max(250, this.renewAt - Date.now())) : CHECK_MS;
      this.timer = setTimeout(() => void this.queue(run), next).unref();
    });
    return this.task;
  }

  private async check(signal: AbortSignal) {
    const current = await this.network.route(signal).catch(() => undefined);
    signal.throwIfAborted();
    const changed = current?.address !== this.route?.address || current?.gateway !== this.route?.gateway;
    this.route = current;
    if (changed || !current) await this.remove();
    if (!current) { this.state = "unsupported"; return; }
    if (this.lease) {
      if (Date.now() < this.renewAt) return;
      try {
        this.track(await this.lease.renew(signal));
        return;
      } catch {
        signal.throwIfAborted();
        await this.remove();
      }
    }
    const port = await this.icePort();
    signal.throwIfAborted();
    const result = port ? await this.network.map(current, port, signal) : undefined;
    if (result && result !== "double-nat") {
      this.internalPort = port;
      this.track(result);
    }
    if (!signal.aborted) this.state = result === "double-nat" ? result : result ? "mapped" : "unsupported";
  }

  private track(lease: RouterLease) {
    this.lease = lease;
    const now = Date.now();
    this.expiresAt = now + lease.seconds * 1000;
    this.renewAt = now + Math.min(30 * 60, lease.seconds / 2) * 1000;
  }

  private async remove() {
    const lease = this.lease;
    this.lease = undefined;
    this.internalPort = undefined;
    this.expiresAt = 0;
    await lease?.remove().catch(() => {});
  }
}
