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

const UDP_CANDIDATE = /^a=candidate:[\w+/]+ 1 udp \d+ (\S+) (\d+) typ (\w+)/i;

export function injectMappedCandidate(sdp: string, candidate: RouterAddress, internalPort: number): string {
  if (externalAddress(candidate.address) !== "public" || !Number.isInteger(candidate.port) || candidate.port < 1 || candidate.port > 65535) return sdp;
  const newline = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(newline);
  const start = lines.findIndex((line) => /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel\b/i.test(line));
  if (start < 0) return sdp;
  const next = lines.findIndex((line, index) => index > start && line.startsWith("m="));
  const end = next < 0 ? lines.length - Number(lines.at(-1) === "") : next;
  const media = lines.slice(start, end);
  if (!media.some((line) => {
    const [, , port, type] = UDP_CANDIDATE.exec(line) ?? [];
    return type?.toLowerCase() === "host" && Number(port) === internalPort;
  })) return sdp;
  const filtered = media.filter((line) => {
    const [, address, port] = UDP_CANDIDATE.exec(line) ?? [];
    return address !== candidate.address || Number(port) !== candidate.port;
  });
  const marker = filtered.indexOf("a=end-of-candidates");
  // Prefer the real LAN host candidate and prioritize the explicit mapping over STUN.
  filtered.splice(marker < 0 ? filtered.length : marker, 0,
    `a=candidate:youhaness 1 UDP 1862270975 ${candidate.address} ${candidate.port} typ host`);
  return [...lines.slice(0, start), ...filtered, ...lines.slice(end)].join(newline);
}
