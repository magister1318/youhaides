const candidateTypes = ["host", "srflx", "prflx", "relay", "unknown"] as const;
type CandidateType = typeof candidateTypes[number];
const iceStates = ["new", "checking", "connected", "completed", "disconnected", "failed", "closed"] as const;
const connectionStates = ["new", "connecting", "connected", "disconnected", "failed", "closed"] as const;
const pairStates = ["frozen", "waiting", "in-progress", "failed", "succeeded", "unknown"] as const;
const ipFamilies = ["ipv4", "ipv6", "unknown"] as const;
const outcomes = ["connected", "failed", "given-up"] as const;
export const MAX_ICE_PAIRS = 48;

export type IceTimeline = { state: string; ms: number }[];
export type CandidateCounts = Record<CandidateType | "ipv4" | "ipv6", number>;
export type CandidatePairTypes = { localType: CandidateType; remoteType: CandidateType };
export type IceStatsCounts = { local: number; remote: number; pairs: number };
const candidateErrors = ["Candidate syntax is invalid", "Candidate media section is invalid", "Candidate ICE username does not match",
  "Remote description is missing", "Peer connection is closed", "Browser rejected the candidate"] as const;
type CandidateError = typeof candidateErrors[number];
type PhonePairDetails = CandidatePairTypes & {
  state: typeof pairStates[number];
  requestsSent?: number; responsesReceived?: number; requestsReceived?: number; responsesSent?: number; nominated?: boolean;
};
type PhonePair = PhonePairDetails & { remoteMapped: boolean | null; selected: boolean };
export type CheckingPair = PhonePairDetails & {
  localFamily: typeof ipFamilies[number]; remoteFamily: typeof ipFamilies[number];
  remoteMapped: boolean; hasCurrentRoundTripTime: boolean;
};
export type PhoneIceReport = {
  outcome: typeof outcomes[number]; ice: IceTimeline; connection: IceTimeline;
  offerGatheringComplete?: boolean; offerCandidates?: CandidateCounts; answerApplied?: boolean; answerCandidates?: CandidateCounts;
  statsCounts?: IceStatsCounts; checkingStats?: IceStatsCounts; checkingPairs?: CheckingPair[];
  remoteCandidatesAdded?: number; remoteCandidateErrorCount?: number; remoteCandidateErrors?: CandidateError[];
  localCandidates: CandidateCounts; statsAvailable: boolean; pairs: PhonePair[]; omittedPairs: number;
};
export type PcIceReport = {
  connection: IceTimeline; localCandidates: CandidateCounts; remoteCandidates: CandidateCounts;
  answerAckMs?: number;
  remotePrflxObserved: boolean; selectedPair?: CandidatePairTypes; selectedPairAtFailure?: CandidatePairTypes | null;
};

export function candidateType(value: unknown): CandidateType {
  return oneOf(value, candidateTypes) ?? "unknown";
}

export function readIceCandidate(line: string) {
  const match = /^(?:a=)?candidate:([\w+/]+)\s+(\d+)\s+(\w+)\s+(\d+)\s+(\S+)\s+(\d+)\s+typ\s+(\w+)\b/i.exec(line);
  if (!match) return;
  const [, foundation, component, protocol, priority, address, port, type] = match;
  return { foundation, component: Number(component), protocol: protocol!.toLowerCase(), priority: Number(priority),
    address: address!, port: Number(port), type: candidateType(type!.toLowerCase()) };
}

export function sdpCandidates(sdp: string) {
  return sdp.split(/\r?\n/).flatMap((line) => readIceCandidate(line) ?? []);
}

export function splitIceSdp(sdp: string) {
  const newline = sdp.includes("\r\n") ? "\r\n" : "\n";
  const sections = sdp.split(/^(?=m=)/m);
  const session = sections.shift() ?? "";
  const media = sections.map((section, index) => {
    const lines = section.split(newline);
    const sdpMid = lines.find((line) => line.startsWith("a=mid:"))?.slice(6) ?? null;
    return { sdpMid, sdpMLineIndex: index,
      candidates: lines.filter((line) => line.startsWith("a=candidate:")).map((line) => line.slice(2)),
      complete: lines.includes("a=end-of-candidates"),
      description: lines.filter((line) => !line.startsWith("a=candidate:") && line !== "a=end-of-candidates").join(newline) };
  });
  return { description: session + media.map((entry) => entry.description).join(""), media };
}

export function candidateErrorMessage(error: unknown): CandidateError {
  const { name, message } = object(error);
  const reason = typeof message === "string" ? message : "";
  if (name === "SyntaxError" || /parse|syntax|malformed|invalid (?:port|priority|protocol)/i.test(reason)) return candidateErrors[0];
  if (/media|m-?line|\bmid\b/i.test(reason)) return candidateErrors[1];
  if (/ufrag|username fragment/i.test(reason)) return candidateErrors[2];
  if (/remote description/i.test(reason)) return candidateErrors[3];
  if (/closed/i.test(reason)) return candidateErrors[4];
  return candidateErrors[5];
}

export function countCandidates(candidates: Iterable<{ type: unknown; address?: unknown }>): CandidateCounts {
  const counts: CandidateCounts = { host: 0, srflx: 0, prflx: 0, relay: 0, unknown: 0, ipv4: 0, ipv6: 0 };
  for (const { type, address } of candidates) {
    counts[candidateType(type)]++;
    const family = candidateFamily(address);
    if (family !== "unknown") counts[family]++;
  }
  return counts;
}

export function candidateFamily(address: unknown): CheckingPair["localFamily"] {
  if (typeof address !== "string") return "unknown";
  if (address.includes(":")) return "ipv6";
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(address) ? "ipv4" : "unknown";
}

export function markIceState(timeline: IceTimeline, state: string, ms: number, ice: boolean) {
  if (!oneOf(state, ice ? iceStates : connectionStates) || timeline.at(-1)?.state === state) return false;
  if (timeline.length === 16) timeline.splice(1, 1);
  timeline.push({ state, ms: Math.round(ms) });
  return true;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return allowed.find((entry) => entry === value);
}
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}
function counter(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}
function timeline(value: unknown, states: readonly string[]): IceTimeline {
  return (Array.isArray(value) ? value.slice(0, 16) : []).flatMap((item) => {
    const entry = object(item);
    const state = oneOf(entry.state, states);
    const ms = counter(entry.ms);
    return state && ms !== undefined ? [{ state, ms }] : [];
  });
}
function counts(value: unknown): CandidateCounts {
  const safe = countCandidates([]);
  const source = object(value);
  for (const key of Object.keys(safe) as (keyof CandidateCounts)[]) safe[key] = counter(source[key]) ?? 0;
  return safe;
}

function statsCounts(value: unknown): IceStatsCounts | undefined {
  const source = object(value);
  const local = counter(source.local), remote = counter(source.remote), pairs = counter(source.pairs);
  if (local !== undefined && remote !== undefined && pairs !== undefined) return { local, remote, pairs };
}

function pairDetails(pair: Record<string, unknown>): PhonePairDetails {
  return { localType: candidateType(pair.localType), remoteType: candidateType(pair.remoteType),
    state: oneOf(pair.state, pairStates) ?? "unknown", nominated: bool(pair.nominated),
    requestsSent: counter(pair.requestsSent), responsesReceived: counter(pair.responsesReceived),
    requestsReceived: counter(pair.requestsReceived), responsesSent: counter(pair.responsesSent) };
}

export function sanitizeCheckingPair(value: unknown): CheckingPair {
  const pair = object(value);
  return { ...pairDetails(pair), localFamily: oneOf(pair.localFamily, ipFamilies) ?? "unknown",
    remoteFamily: oneOf(pair.remoteFamily, ipFamilies) ?? "unknown", remoteMapped: pair.remoteMapped === true,
    hasCurrentRoundTripTime: pair.hasCurrentRoundTripTime === true };
}

// Rebuild reports at the persistence boundary. Keep only predefined diagnostic strings.
export function sanitizePhoneIceReport(value: unknown): PhoneIceReport | undefined {
  const source = object(value);
  const outcome = oneOf(source.outcome, outcomes);
  if (!outcome) return;
  const errors = source.remoteCandidateErrors;
  return {
    outcome, ice: timeline(source.ice, iceStates), connection: timeline(source.connection, connectionStates),
    offerGatheringComplete: bool(source.offerGatheringComplete),
    offerCandidates: source.offerCandidates ? counts(source.offerCandidates) : undefined,
    answerApplied: bool(source.answerApplied), answerCandidates: source.answerCandidates ? counts(source.answerCandidates) : undefined,
    localCandidates: counts(source.localCandidates), statsCounts: statsCounts(source.statsCounts), checkingStats: statsCounts(source.checkingStats),
    checkingPairs: Array.isArray(source.checkingPairs) ? source.checkingPairs.slice(0, MAX_ICE_PAIRS).map(sanitizeCheckingPair) : undefined,
    remoteCandidatesAdded: counter(source.remoteCandidatesAdded), remoteCandidateErrorCount: counter(source.remoteCandidateErrorCount),
    remoteCandidateErrors: Array.isArray(errors) ? candidateErrors.filter((message) => errors.includes(message)) : undefined,
    statsAvailable: source.statsAvailable === true, omittedPairs: counter(source.omittedPairs) ?? 0,
    pairs: (Array.isArray(source.pairs) ? source.pairs.slice(0, MAX_ICE_PAIRS) : []).map((item) => {
      const pair = object(item);
      return { ...pairDetails(pair), remoteMapped: bool(pair.remoteMapped) ?? null, selected: pair.selected === true };
    }),
  };
}
