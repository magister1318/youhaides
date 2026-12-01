import { randomInt } from "node:crypto";
import { createSocket } from "node:dgram";
import { createRequire } from "node:module";
import type { IceUdpMuxListener } from "node-datachannel";

const require = createRequire(import.meta.url);
export async function rtcNative() {
  return import.meta.url.endsWith("/core.mjs")
    ? require("./phone-native/node_datachannel.node") as typeof import("node-datachannel")
    : import("node-datachannel");
}

function available(port: number, type: "udp4" | "udp6") {
  return new Promise<boolean>((resolve) => {
    const socket = createSocket({ type, ipv6Only: type === "udp6", reuseAddr: false });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      socket.close(() => resolve(type === "udp6" && ["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"].includes(error.code ?? "")));
    });
    socket.bind({ port, exclusive: true }, () => socket.close(() => resolve(true)));
  });
}

export class IcePort {
  private opening?: Promise<number | undefined>;
  private listener?: IceUdpMuxListener;
  private closed = false;

  constructor(private port: number | undefined, private readonly save: (port: number) => void) {}

  open(excludedPort?: number) {
    if (this.closed) return Promise.resolve(undefined);
    return this.opening ??= this.bind(excludedPort).finally(() => {
      if (!this.listener) this.opening = undefined;
    });
  }

  async close() {
    this.closed = true;
    await this.opening;
    this.listener?.stop();
    this.listener = undefined;
  }

  private async bind(excludedPort?: number) {
    const native = await rtcNative().catch(() => undefined);
    if (!native?.IceUdpMuxListener) return;
    const preferred = this.port;
    const ports = new Set([preferred, ...Array.from({ length: 8 }, () => randomInt(40000, 60001))]);
    for (const port of ports) {
      if (this.closed) return;
      if (typeof port !== "number" || !Number.isInteger(port) || port < 40000 || port > 60000 || port === excludedPort) continue;
      // The native mux may share a socket on Windows, so check both families before opening it.
      if (!await available(port, "udp4") || !await available(port, "udp6") || this.closed) continue;
      let listener: IceUdpMuxListener;
      try { listener = new native.IceUdpMuxListener(port); }
      catch { continue; }
      if (listener.port() !== port) { listener.stop(); continue; }
      try {
        if (port !== preferred) this.save(port);
      } catch {
        listener.stop();
        return;
      }
      this.port = port;
      this.listener = listener;
      return port;
    }
  }
}
