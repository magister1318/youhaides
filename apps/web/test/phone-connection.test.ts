import assert from "node:assert/strict";
import { test } from "node:test";
import { candidateErrorMessage, sanitizePhoneIceReport, splitIceSdp, type CheckingPair } from "../../../packages/core/src/phone/ice-diagnostics.ts";
import { DirectAttemptWindow, directRetryDelay, ParallelConnection, rememberDirect } from "../src/phone/connection.ts";
import { summarizeIceStats } from "../src/phone/ice-stats.ts";

test("a late first answer gets a full 30 seconds even after the slow workspace opens", () => {
  let elapsed = 8_000;
  const race = new ParallelConnection(() => elapsed, false);
  const timing = new DirectAttemptWindow(3_000);
  race.snapshot("slow");
  assert.equal(timing.active(33_000), true);
  assert.equal(timing.active(48_000), false);
  timing.answerReceived(33_000);
  assert.equal(timing.active(62_999), true);
  assert.equal(timing.active(63_000), false);
  elapsed = 62_999;
  race.snapshot("direct");
  assert.deepEqual([race.firstScreenMs, race.directMs], [8_000, 62_999]);
});

test("only the first failed attempt gets a 30-second retry", () => {
  assert.deepEqual([1, 2, 3].map(directRetryDelay), [30_000, 120_000, 120_000]);
});

test("ICE summary compares mapped endpoints and reports only counts, states and booleans", () => {
  const stats = new Map([
    ["transport", { type: "transport", selectedCandidatePairId: "selected", usernameFragment: "private-fragment" }],
    ["selected", { type: "candidate-pair", localCandidateId: "v4", remoteCandidateId: "remote",
      state: "succeeded", requestsSent: 7, responsesReceived: 3, requestsReceived: 2, responsesSent: 2,
      nominated: true, currentRoundTripTime: 0 }],
    ["hidden-pair", { type: "candidate-pair", localCandidateId: "v6", remoteCandidateId: "hidden", state: "in-progress" }],
    ["wrong-port", { type: "candidate-pair", localCandidateId: "mdns", remoteCandidateId: "other", state: "failed" }],
    ["v4", { type: "local-candidate", candidateType: "srflx", ip: "198.51.100.13" }],
    ["v6", { type: "local-candidate", candidateType: "host", address: "2001:db8::1" }],
    ["mdns", { type: "local-candidate", candidateType: "host", address: "unique-name.local" }],
    ["remote", { type: "remote-candidate", candidateType: "srflx", protocol: "udp", address: "203.0.113.15", port: 52345 }],
    ["other", { type: "remote-candidate", candidateType: "host", protocol: "udp", address: "203.0.113.15", port: 51234 }],
    ["hidden", { type: "remote-candidate", candidateType: "host", port: 52345 }],
  ]);
  const mapped = { address: "203.0.113.15", port: 52345 };
  const checkingPairs = new Map<string, CheckingPair>();
  const summary = summarizeIceStats(stats, mapped, checkingPairs);
  assert.deepEqual(summary.statsCounts, { local: 3, remote: 3, pairs: 3 });
  assert.deepEqual(summary.localCandidates, { host: 2, srflx: 1, prflx: 0, relay: 0, unknown: 0, ipv4: 1, ipv6: 1 });
  assert.deepEqual(summary.pairs[0], {
    localType: "srflx", remoteType: "srflx", remoteMapped: true, selected: true, state: "succeeded", nominated: true,
    requestsSent: 7, responsesReceived: 3, requestsReceived: 2, responsesSent: 2,
  });
  assert.equal(summary.pairs[1]?.remoteMapped, null);
  assert.equal(summary.pairs[2]?.remoteMapped, false);
  assert.doesNotMatch(JSON.stringify(summary), /203\.0\.113|198\.51\.100|2001:db8|unique-name|private-fragment|52345|CandidateId/);

  stats.delete("remote");
  stats.set("selected", { type: "candidate-pair", localCandidateId: "v4", remoteCandidateId: "remote",
    state: "failed", requestsSent: 9, responsesReceived: 0, responsesSent: 0, nominated: false });
  summarizeIceStats(stats, mapped, checkingPairs);
  assert.equal(summarizeIceStats(new Map(), mapped, checkingPairs).pairs.length, 0);
  assert.deepEqual(checkingPairs.get("selected"), {
    localType: "srflx", remoteType: "srflx", localFamily: "ipv4", remoteFamily: "ipv4", remoteMapped: true, state: "failed",
    requestsSent: 9, responsesReceived: 3, requestsReceived: 2, responsesSent: 2, nominated: true, hasCurrentRoundTripTime: true,
  });
  assert.equal(checkingPairs.get("hidden-pair")?.localFamily, "ipv6");
  assert.equal(checkingPairs.get("hidden-pair")?.remoteFamily, "unknown");
  assert.equal(checkingPairs.get("wrong-port")?.remoteMapped, false);
  assert.doesNotMatch(JSON.stringify([...checkingPairs.values()]), /203\.0\.113|198\.51\.100|2001:db8|unique-name|private-fragment|52345|CandidateId/);
});

test("the answer keeps BUNDLE and ICE credentials while candidates retain their media index and MID", () => {
  const host = "candidate:1 1 UDP 2114977791 192.0.2.1 51234 typ host";
  const srflx = "candidate:youhaness 1 UDP 1694498815 203.0.113.15 52345 typ srflx raddr 0.0.0.0 rport 0 generation 0 ufrag fixture";
  const metadata = ["v=0", "a=group:BUNDLE audio data", "a=ice-options:ice2 trickle"];
  const audio = ["m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:audio"];
  const data = ["m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:data", "a=ice-ufrag:fixture", "a=ice-pwd:fixture-password"];
  for (const newline of ["\r\n", "\n"]) {
    const answer = [...metadata, ...audio, `a=${host}`, ...data, `a=${srflx}`, "a=end-of-candidates", ""].join(newline);
    const result = splitIceSdp(answer);
    assert.equal(result.description, [...metadata, ...audio, ...data, ""].join(newline));
    assert.deepEqual(result.media.map(({ description, ...section }) => section), [
      { sdpMid: "audio", sdpMLineIndex: 0, candidates: [host], complete: false },
      { sdpMid: "data", sdpMLineIndex: 1, candidates: [srflx], complete: true },
    ]);
  }
});

test("PC checks the telemetry schema before writing it to phone.json", () => {
  const report = sanitizePhoneIceReport({ outcome: "failed", address: "203.0.113.15", sdp: "a=ice-pwd:fixture-secret",
    connection: [{ state: "failed", ms: 1234, usernameFragment: "fixture-secret" }, { state: "203.0.113.15", ms: 6 }],
    localCandidates: { host: 2, srflx: "203.0.113.15", ipv4: 1 }, statsCounts: { local: 2, remote: 0, pairs: 0 },
    remoteCandidatesAdded: 5, remoteCandidateErrorCount: 2,
    remoteCandidateErrors: ["Bad candidate from 203.0.113.15", candidateErrorMessage(new Error("Invalid port for 203.0.113.15"))],
    checkingPairs: [{ localType: "host", localFamily: "ipv6", remoteFamily: "203.0.113.15", remoteMapped: true,
      requestsSent: 3, state: "in-progress", currentRoundTripTime: 0.04, hasCurrentRoundTripTime: true, id: "fixture-secret" }],
    pairs: [{ localType: "host", remoteType: "203.0.113.15", remoteMapped: true, requestsSent: 2, port: 52345 }] });
  assert.deepEqual(report?.connection, [{ state: "failed", ms: 1234 }]);
  assert.equal(report?.localCandidates.srflx, 0);
  assert.equal(report?.pairs[0]?.remoteType, "unknown");
  assert.deepEqual(report?.statsCounts, { local: 2, remote: 0, pairs: 0 });
  assert.equal(report?.remoteCandidatesAdded, 5);
  assert.equal(report?.remoteCandidateErrorCount, 2);
  assert.deepEqual(report?.remoteCandidateErrors, ["Candidate syntax is invalid"]);
  assert.deepEqual(report?.checkingPairs?.map((pair) => [pair.localFamily, pair.remoteFamily, pair.hasCurrentRoundTripTime]), [["ipv6", "unknown", true]]);
  assert.doesNotMatch(JSON.stringify(report), /address|203\.0\.113|fixture-secret|52345|sdp|0\.04/);
});

test("slow and direct setup start together, and a late direct snapshot upgrades the same attempt", async () => {
  let now = 0;
  const attempt = new ParallelConnection(() => now, false);
  let publish!: () => void;
  const started: string[] = [];
  const ready = attempt.start(() => {
    started.push("slow");
    return new Promise<void>((resolve) => { publish = resolve; });
  }, async (offer) => {
    started.push("direct");
    await offer;
    assert.equal(attempt.mode, "slow");
  });
  assert.deepEqual(started, ["slow", "direct"]);
  now = 6100;
  attempt.snapshot("slow");
  publish();
  await ready;
  now = 11_900;
  attempt.snapshot("direct");
  assert.equal(attempt.mode, "direct");
  assert.deepEqual([attempt.firstScreenMs, attempt.directMs], [6100, 11_900]);
});

test("a direct snapshot that arrives first is used immediately", () => {
  let now = 4500;
  const attempt = new ParallelConnection(() => now, false);
  attempt.snapshot("direct");
  now = 7000;
  attempt.snapshot("slow");
  assert.equal(attempt.mode, "direct");
  assert.deepEqual([attempt.firstScreenMs, attempt.directMs], [4500, 4500]);
});

test("two direct failures on one network leave the attempt slow and prefer its next slow snapshot", () => {
  const history: Record<string, number> = {};
  rememberDirect(history, "cellular", false);
  rememberDirect(history, "wifi", true);
  rememberDirect(history, "cellular", false);
  assert.deepEqual(history, { cellular: 2, wifi: 0 });
  let now = 5000;
  const attempt = new ParallelConnection(() => now, history.cellular >= 2);
  attempt.snapshot("direct");
  assert.equal(attempt.waitingForSlow, true);
  assert.equal(attempt.firstScreenMs, undefined);
  now = 6500;
  attempt.snapshot("slow");
  now = 20_000;
  assert.deepEqual([attempt.mode, attempt.firstScreenMs, attempt.directMs], ["slow", 6500, undefined]);
  rememberDirect(history, "cellular", true);
  assert.equal(history.cellular, 0);
});
