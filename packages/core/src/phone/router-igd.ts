import { createSocket } from "node:dgram";
import { request } from "node:http";
import { randomInt } from "node:crypto";
import { isIPv4 } from "node:net";
import type { RouterRoute } from "./router-route.ts";

export const LEASE_SECONDS = 3600;
const DESCRIPTION = "Youhaness";
const IGD = "urn:schemas-upnp-org:device:InternetGatewayDevice:";
const SERVICE = /^urn:schemas-upnp-org:service:(?:WANIPConnection:[12]|WANPPPConnection:1)$/;
const LIMIT = 256 * 1024;
const HTTP_TIMEOUT = 1500;
const CONFLICT = 718;
const NO_ENTRY = 714;

export interface RouterAddress { address: string; port: number }
export interface RouterLease extends RouterAddress {
  seconds: number;
  renew(signal: AbortSignal): Promise<RouterLease>;
  remove(): Promise<void>;
}
export type RouterResult = RouterLease | "double-nat" | undefined;

export function externalAddress(address: string): "public" | "double-nat" | "invalid" {
  if (!isIPv4(address)) return "invalid";
  const [a, b] = address.split(".").map(Number) as [number, number, number, number];
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) {
    return "double-nat";
  }
  if (a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224) return "invalid";
  return "public";
}

function routerUrl(value: string, gateway: string, base?: URL): URL | undefined {
  try {
    const url = new URL(value, base);
    if (url.protocol === "http:" && url.hostname === gateway && !url.username && !url.password && !url.hash) return url;
  } catch { /* ignore malformed advertisements */ }
}

export function ssdpLocation(message: string, sender: string, gateway: string): URL | undefined {
  if (sender !== gateway || !/^HTTP\/1\.[01] 200\b/.test(message)) return;
  const target = /^st:[ \t]*([^\r\n]+)$/im.exec(message)?.[1]?.trim();
  if (!target || !(target === "upnp:rootdevice" || target === IGD + "1" || target === IGD + "2" || SERVICE.test(target))) return;
  const location = /^location:[ \t]*([^\r\n]+)$/im.exec(message)?.[1]?.trim();
  if (location) return routerUrl(location, gateway);
}

export async function discoverIgd(route: RouterRoute, signal: AbortSignal, target = { address: "239.255.255.250", port: 1900 }) {
  signal.throwIfAborted();
  return new Promise<URL[]>((resolve) => {
    const socket = createSocket("udp4");
    const locations = new Map<string, URL>();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      socket.close();
      resolve([...locations.values()]);
    };
    const timer = setTimeout(finish, 1400);
    signal.addEventListener("abort", finish, { once: true });
    socket.once("error", finish);
    socket.on("message", (data, remote) => {
      const location = ssdpLocation(data.toString("ascii"), remote.address, route.gateway);
      if (location && locations.size < 4) locations.set(location.href, location);
    });
    socket.bind(0, route.address, () => {
      if (finished) return;
      if (target.address === "239.255.255.250") {
        try { socket.setMulticastInterface(route.address); }
        catch { finish(); return; }
      }
      for (const st of [IGD + "1", IGD + "2", "upnp:rootdevice"]) {
        const query = ["M-SEARCH * HTTP/1.1", `HOST: ${target.address}:${target.port}`, 'MAN: "ssdp:discover"', "MX: 1", `ST: ${st}`, "", ""].join("\r\n");
        socket.send(query, target.port, target.address, () => {});
      }
    });
  });
}

function xmlValue(xml: string, name: string) {
  const raw = new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([^<]*)</(?:[\\w.-]+:)?${name}\\s*>`, "i").exec(xml)?.[1];
  return raw?.trim().replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" })[entity]!);
}

export function soapRequest(service: string, action: string, values: Record<string, string | number>) {
  const escape = (value: string | number) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const args = Object.entries(values).map(([key, value]) => `<${key}>${escape(value)}</${key}>`).join("");
  const body = '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${service}">${args}</u:${action}></s:Body></s:Envelope>`;
  return { body, headers: { SOAPAction: `"${service}#${action}"`, "Content-Type": 'text/xml; charset="utf-8"', "Content-Length": Buffer.byteLength(body) } };
}

function routerHttp(url: URL, address: string, signal?: AbortSignal, soap?: ReturnType<typeof soapRequest>) {
  return new Promise<{ status: number; xml: string }>((resolve, reject) => {
    const deadline = AbortSignal.timeout(HTTP_TIMEOUT);
    const req = request(url, { localAddress: address, agent: false, method: soap ? "POST" : "GET", headers: soap?.headers,
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline }, (res) => {
      let bytes = 0;
      const chunks: Buffer[] = [];
      res.on("error", reject);
      res.on("data", (data: Buffer) => {
        bytes += data.length;
        if (bytes > LIMIT) req.destroy(new Error("IGD response size"));
        else chunks.push(data);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, xml: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(soap?.body);
  });
}

class SoapFault extends Error {
  constructor(readonly code: number) { super("IGD SOAP fault"); }
}

type IgdOptions = { description?: string; seconds?: number };

function igdService(url: URL, service: string, route: RouterRoute, internalPort: number, options: IgdOptions) {
  const { description = DESCRIPTION, seconds = LEASE_SECONDS } = options;
  const call = async (action: string, args: Record<string, string | number> = {}, signal?: AbortSignal) => {
    const { status, xml } = await routerHttp(url, route.address, signal, soapRequest(service, action, args));
    const code = Number(xmlValue(xml, "errorCode"));
    if (status !== 200 || code) throw new SoapFault(code);
    if (!new RegExp(`<(?:[\\w.-]+:)?${action}Response(?:[\\s/>])`, "i").test(xml)) throw new Error("IGD SOAP response");
    return xml;
  };
  const getAddress = async (signal: AbortSignal) => xmlValue(await call("GetExternalIPAddress", {}, signal), "NewExternalIPAddress") ?? "";
  const entry = (port: number) => ({ NewRemoteHost: "", NewExternalPort: port, NewProtocol: "UDP" });
  const read = async (port: number, signal?: AbortSignal) => {
    try {
      const xml = await call("GetSpecificPortMappingEntry", entry(port), signal);
      return { internalClient: xmlValue(xml, "NewInternalClient"), internalPort: Number(xmlValue(xml, "NewInternalPort")),
        enabled: xmlValue(xml, "NewEnabled"), description: xmlValue(xml, "NewPortMappingDescription"), protocol: "UDP" as const };
    } catch (error) {
      if (error instanceof SoapFault && error.code === NO_ENTRY) return;
      throw error;
    }
  };
  const owner = async (port: number, signal?: AbortSignal) => {
    const entry = await read(port, signal);
    if (!entry) return "free";
    return entry.internalClient === route.address && entry.internalPort === internalPort && entry.description === description ? "ours" : "busy";
  };
  const remove = async (port: number) => {
    if (await owner(port) === "ours") await call("DeletePortMapping", entry(port));
  };
  const add = async (address: string, port: number, signal: AbortSignal): Promise<RouterLease | undefined> => {
    if (await owner(port, signal) === "busy") return;
    signal.throwIfAborted();
    // Let a mutating request finish even if stopped so its lease can be deleted.
    try {
      await call("AddPortMapping", { ...entry(port), NewInternalPort: internalPort, NewInternalClient: route.address,
        NewEnabled: 1, NewPortMappingDescription: description, NewLeaseDuration: seconds });
    } catch (error) {
      if (error instanceof SoapFault && error.code === CONFLICT) return;
      await remove(port).catch(() => {});
      throw error;
    }
    return { address, port, seconds, remove: () => remove(port), renew: async (renewSignal) => {
      const next = await getAddress(renewSignal);
      if (externalAddress(next) !== "public") throw new Error("IGD external address changed");
      const lease = await add(next, port, renewSignal);
      if (!lease) throw new Error("IGD mapping conflict");
      return lease;
    } };
  };
  const map = async (signal: AbortSignal): Promise<RouterResult> => {
    const address = await getAddress(signal);
    const kind = externalAddress(address);
    if (kind === "double-nat") return kind;
    if (kind === "invalid") return;
    const ports = new Set([internalPort, ...Array.from({ length: 4 }, () => randomInt(40000, 60001))]);
    for (const port of ports) {
      const lease = await add(address, port, signal);
      if (lease) return lease;
    }
  };
  return { read, map };
}

async function* igdServices(route: RouterRoute, port: number, locations: URL[], signal: AbortSignal, options: IgdOptions) {
  for (const location of locations) {
    signal.throwIfAborted();
    const url = routerUrl(location.href, route.gateway);
    if (!url) continue;
    const description = await routerHttp(url, route.address, signal).catch(() => undefined);
    if (description?.status !== 200) continue;
    const base = routerUrl(xmlValue(description.xml, "URLBase") ?? "", route.gateway) ?? url;
    const services = description.xml.matchAll(/<(?:[\w.-]+:)?service\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?service\s*>/gi);
    for (const [, serviceXml] of services) {
      signal.throwIfAborted();
      const service = xmlValue(serviceXml!, "serviceType") ?? "";
      const control = xmlValue(serviceXml!, "controlURL");
      if (!SERVICE.test(service) || !control) continue;
      const endpoint = routerUrl(control, route.gateway, base);
      if (!endpoint) continue;
      yield igdService(endpoint, service, route, port, options);
    }
  }
}

export async function readIgdMapping(route: RouterRoute, port: number, locations: URL[], signal: AbortSignal) {
  let read = false;
  for await (const service of igdServices(route, port, locations, signal, {})) {
    try {
      const entry = await service.read(port, signal);
      if (entry) return { state: "present", entry } as const;
      read = true;
    } catch { signal.throwIfAborted(); }
  }
  return { state: read ? "missing" : "unavailable" } as const;
}

export async function mapIgd(route: RouterRoute, port: number, locations: URL[], signal: AbortSignal, options: IgdOptions = {}): Promise<RouterResult> {
  let doubleNat = false;
  for await (const service of igdServices(route, port, locations, signal, options)) {
    const result = await service.map(signal).catch(() => undefined);
    if (result === "double-nat") doubleNat = true;
    else if (result) return result;
  }
  if (doubleNat) return "double-nat";
}
