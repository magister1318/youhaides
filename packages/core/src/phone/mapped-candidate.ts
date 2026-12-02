import { readIceCandidate } from "./ice-diagnostics.ts";
import { externalAddress, type RouterAddress } from "./router-igd.ts";
import type { Result } from "./protocol.ts";

export function sameEndpoint(first: RouterAddress | undefined, second: RouterAddress | undefined) {
  return !!first && !!second && first.address === second.address && first.port === second.port;
}

type CandidateEndpoint = RouterAddress & { type: string };

export function directResult(pair: { local: CandidateEndpoint; remote: CandidateEndpoint } | null,
  advertised?: RouterAddress, selectedByPhone?: RouterAddress, mapping?: { address: string; port: number; internalPort: number }): Result {
  if (sameEndpoint(advertised, selectedByPhone) || sameEndpoint(advertised, pair?.local)) return "direct-mapped";
  if (mapping && pair?.local.type === "host" && pair.local.port === mapping.internalPort &&
    (pair.remote.type === "prflx" || pair.remote.type === "srflx") && externalAddress(pair.remote.address) === "public") return "direct-mapped";
  if (pair?.local.address.includes(":") || pair?.remote.address.includes(":")) return "direct-ipv6";
  return pair?.local.type === "host" && pair.remote.type === "host" ? "direct-host" : "direct-srflx";
}

export function injectMappedCandidate(sdp: string, candidate: RouterAddress, internalPort: number, internalAddress: string): string {
  if (externalAddress(candidate.address) !== "public" || !Number.isInteger(candidate.port) || candidate.port < 1 || candidate.port > 65535) return sdp;
  const newline = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(newline);
  const start = lines.findIndex((line) => /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\b/i.test(line));
  if (start < 0) return sdp;
  const next = lines.findIndex((line, index) => index > start && line.startsWith("m="));
  const end = next < 0 ? lines.length - Number(lines.at(-1) === "") : next;
  const media = lines.slice(start, end);
  const udp = media.flatMap((line) => readIceCandidate(line) ?? []).filter((entry) => entry.component === 1 && entry.protocol === "udp");
  const hosts = udp.filter((entry) => entry.type === "host" && entry.port === internalPort);
  if (!hosts.length || hosts.some((entry) => sameEndpoint(entry, candidate))) return sdp;
  const base = hosts.find((entry) => entry.address === internalAddress);
  const filtered = media.filter((line) => {
    const entry = readIceCandidate(line);
    return entry?.component !== 1 || entry.protocol !== "udp" || !sameEndpoint(entry, candidate);
  });
  const marker = filtered.indexOf("a=end-of-candidates");
  // Use the router's LAN base when the native answer advertises it.
  // RFC 8839 uses 0.0.0.0:9 when the base is unavailable to signal.
  filtered.splice(marker < 0 ? filtered.length : marker, 0,
    `a=candidate:youhaness 1 UDP 1694498815 ${candidate.address} ${candidate.port} typ srflx raddr ${base?.address ?? "0.0.0.0"} rport ${base?.port ?? 9}`);
  return [...lines.slice(0, start), ...filtered, ...lines.slice(end)].join(newline);
}
