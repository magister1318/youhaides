import { DIRECT_ANSWER_WAIT_MS, DIRECT_ICE_MS, type Connection } from "../../../../packages/core/src/phone/protocol.ts";

export class DirectAttemptWindow {
  private deadline: number;

  constructor(started: number) { this.deadline = started + DIRECT_ANSWER_WAIT_MS; }

  answerReceived(at: number) { this.deadline = at + DIRECT_ICE_MS; }

  active(now: number) { return now < this.deadline; }
}

export function directRetryDelay(failures: number) {
  return failures === 1 ? 30_000 : 120_000;
}

export async function selectedRemoteCandidate(pc: RTCPeerConnection) {
  try {
    const stats = await pc.getStats();
    for (const transport of stats.values()) {
      if (transport.type !== "transport" || !transport.selectedCandidatePairId) continue;
      const pair = stats.get(transport.selectedCandidatePairId);
      const remote = stats.get(pair?.remoteCandidateId);
      const address = remote?.address ?? remote?.ip;
      if (typeof address === "string" && remote?.protocol === "udp" && Number.isInteger(remote.port)) {
        return { address, port: remote.port as number };
      }
    }
  } catch { /* candidate statistics may be unavailable */ }
}

export class ParallelConnection {
  mode?: Connection;
  firstScreenMs?: number;
  directMs?: number;

  constructor(readonly elapsed: () => number, private readonly preferSlow: boolean) {}

  start<T>(setupSlow: () => Promise<T>, tryDirect: (setup: Promise<T>) => Promise<void>) {
    const setup = setupSlow();
    void tryDirect(setup);
    return setup;
  }

  get waitingForSlow() {
    return this.preferSlow && !this.mode && this.elapsed() < 10_000;
  }

  snapshot(mode: Connection) {
    if ((mode === "direct" && this.waitingForSlow) || this.mode === "direct") return;
    this.mode = mode;
    this.firstScreenMs ??= this.elapsed();
    if (mode === "direct") this.directMs ??= this.elapsed();
  }
}

export function rememberDirect(history: Record<string, number>, network: string, worked: boolean) {
  history[network] = worked ? 0 : Math.min(2, (history[network] ?? 0) + 1);
}
