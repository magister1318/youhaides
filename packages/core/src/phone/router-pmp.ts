import { createSocket } from "node:dgram";
import { randomBytes } from "node:crypto";
import { externalAddress, LEASE_SECONDS, type RouterAddress, type RouterLease, type RouterResult } from "./router-igd.ts";
import type { RouterRoute } from "./router-route.ts";

function exchange(route: RouterRoute, port: number, query: Buffer, match: (reply: Buffer) => boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<Buffer | undefined>((resolve) => {
    const socket = createSocket("udp4");
    let retry: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const finish = (reply?: Buffer) => {
      if (finished) return;
      finished = true;
      clearTimeout(retry);
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      socket.close();
      resolve(reply);
    };
    const cancel = () => finish();
    const timeout = setTimeout(cancel, 1500);
    signal?.addEventListener("abort", cancel, { once: true });
    socket.once("error", cancel);
    socket.on("message", (reply) => { if (match(reply)) finish(reply); });
    socket.bind(0, route.address, () => {
      if (finished) return;
      socket.connect(port, route.gateway, () => {
        if (finished) return;
        const send = () => socket.send(query, (error) => { if (error) cancel(); });
        retry = setTimeout(send, query[0] === 0 ? 250 : 750);
        send();
      });
    });
  });
}

export async function mapNatPmp(route: RouterRoute, internalPort: number, signal: AbortSignal, gatewayPort = 5351): Promise<RouterResult> {
  const queryAddress = async (stop: AbortSignal) => {
    const reply = await exchange(route, gatewayPort, Buffer.from([0, 0]),
      (data) => data.length === 12 && data[0] === 0 && data[1] === 128, stop);
    return reply?.readUInt16BE(2) === 0 ? [...reply.subarray(8)].join(".") : "";
  };
  const map = async (port: number, seconds: number) => {
    const query = Buffer.alloc(12);
    query[1] = 1; // Map UDP
    query.writeUInt16BE(internalPort, 4);
    query.writeUInt16BE(port, 6);
    query.writeUInt32BE(seconds, 8);
    const reply = await exchange(route, gatewayPort, query,
      (data) => data.length === 16 && data[0] === 0 && data[1] === 129 && data.readUInt16BE(8) === internalPort);
    if (reply?.readUInt16BE(2) === 0) return { port: reply.readUInt16BE(10), seconds: reply.readUInt32BE(12) };
  };
  const remove = async () => { await map(0, 0); };
  const acquire = async (address: string, suggested: number, stop: AbortSignal): Promise<RouterLease> => {
    stop.throwIfAborted();
    const mapped = await map(suggested, LEASE_SECONDS);
    if (!mapped?.port || !mapped.seconds) {
      await remove();
      throw new Error("NAT-PMP lease");
    }
    return { ...mapped, address, remove, renew: async (renewSignal) => {
      const next = await queryAddress(renewSignal);
      if (externalAddress(next) !== "public") throw new Error("NAT-PMP external address changed");
      return acquire(next, mapped.port, renewSignal);
    } };
  };
  const address = await queryAddress(signal);
  const kind = externalAddress(address);
  if (kind === "double-nat") return kind;
  if (kind === "public") return acquire(address, internalPort, signal);
}

const IPV4_PREFIX = Buffer.from("00000000000000000000ffff", "hex");
export async function mapPcp(route: RouterRoute, internalPort: number, signal: AbortSignal, gatewayPort = 5351): Promise<RouterResult> {
  const nonce = randomBytes(12);
  const map = async (suggested: RouterAddress, seconds: number) => {
    const query = Buffer.alloc(60);
    query[0] = 2;
    query[1] = 1; // MAP
    query.writeUInt32BE(seconds, 4);
    IPV4_PREFIX.copy(query, 8);
    Buffer.from(route.address.split(".").map(Number)).copy(query, 20);
    nonce.copy(query, 24);
    query[36] = 17; // UDP
    query.writeUInt16BE(internalPort, 40);
    query.writeUInt16BE(suggested.port, 42);
    IPV4_PREFIX.copy(query, 44);
    Buffer.from(suggested.address.split(".").map(Number)).copy(query, 56);
    const reply = await exchange(route, gatewayPort, query, (data) => data.length >= 24 && data[0] === 2 && data[1] === 129 &&
      (data[3] !== 0 && data.length === 24 || data.length >= 60 && data.subarray(24, 36).equals(nonce) &&
        data[36] === 17 && data.readUInt16BE(40) === internalPort));
    if (!reply || reply[3] !== 0) return;
    return { address: reply.subarray(44, 56).equals(IPV4_PREFIX) ? [...reply.subarray(56, 60)].join(".") : "",
      port: reply.readUInt16BE(42), seconds: reply.readUInt32BE(4) };
  };
  const acquire = async (suggested: RouterAddress, stop: AbortSignal): Promise<RouterResult> => {
    stop.throwIfAborted();
    const mapped = await map(suggested, LEASE_SECONDS);
    if (!mapped) return;
    const remove = async () => { await map({ address: mapped.address || suggested.address, port: mapped.port }, 0); };
    const kind = externalAddress(mapped.address);
    if (kind !== "public" || !mapped.port || !mapped.seconds) {
      await remove();
      return kind === "double-nat" ? kind : undefined;
    }
    return { ...mapped, remove, renew: async (renewSignal) => {
      const next = await acquire(mapped, renewSignal);
      if (!next || next === "double-nat") throw new Error("PCP lease");
      return next;
    } };
  };
  return acquire({ address: "0.0.0.0", port: internalPort }, signal);
}
