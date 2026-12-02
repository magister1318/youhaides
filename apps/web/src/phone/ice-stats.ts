import { candidateType, countCandidates, MAX_ICE_PAIRS, sanitizePhoneIceReport, type CandidatePairTypes } from "../../../../packages/core/src/phone/ice-diagnostics.ts";

type BrowserStat = {
  type: string; address?: string; ip?: string; port?: number; protocol?: string; candidateType?: string;
  localCandidateId?: string; remoteCandidateId?: string; selectedCandidatePairId?: string;
  selected?: boolean; nominated?: boolean; state?: string;
  requestsSent?: number; responsesReceived?: number; requestsReceived?: number; responsesSent?: number;
};
type PairStats = CandidatePairTypes & Pick<BrowserStat, "state" | "nominated" | "requestsSent" | "responsesReceived" | "requestsReceived" | "responsesSent"> & {
  remoteMapped: boolean | null; selected: boolean;
};

export function summarizeIceStats(stats: ReadonlyMap<string, BrowserStat>, mapped?: { address: string; port: number }) {
  const selected = new Set<string>();
  for (const stat of stats.values()) {
    if (stat.type === "transport" && stat.selectedCandidatePairId) selected.add(stat.selectedCandidatePairId);
  }
  const local = [];
  let remoteCount = 0;
  const pairs: PairStats[] = [];
  for (const [id, stat] of stats) {
    if (stat.type === "local-candidate") local.push({ type: stat.candidateType, address: stat.address ?? stat.ip });
    if (stat.type === "remote-candidate") remoteCount++;
    if (stat.type !== "candidate-pair") continue;
    const localCandidate = stats.get(stat.localCandidateId ?? "");
    const remote = stats.get(stat.remoteCandidateId ?? "");
    const address = remote?.address || remote?.ip;
    const remoteMapped = !mapped ? false : !address || !remote?.port ? null :
      address === mapped.address && remote.port === mapped.port && (!remote.protocol || remote.protocol.toLowerCase() === "udp");
    pairs.push({
      localType: candidateType(localCandidate?.candidateType), remoteType: candidateType(remote?.candidateType),
      remoteMapped, selected: selected.has(id) || stat.selected === true, state: stat.state, nominated: stat.nominated,
      requestsSent: stat.requestsSent, responsesReceived: stat.responsesReceived,
      requestsReceived: stat.requestsReceived, responsesSent: stat.responsesSent,
    });
  }
  // Keep the selected and mapped pairs even when an interface-heavy host exceeds the frame budget.
  const weight = (pair: PairStats) => Number(pair.selected) * 2 + Number(pair.remoteMapped === true);
  pairs.sort((a, b) => weight(b) - weight(a));
  const safe = sanitizePhoneIceReport({ outcome: "given-up", pairs, localCandidates: countCandidates(local) })!;
  return { pairs: safe.pairs, omittedPairs: Math.max(0, pairs.length - MAX_ICE_PAIRS), localCandidates: safe.localCandidates,
    statsCounts: { local: local.length, remote: remoteCount, pairs: pairs.length } };
}
