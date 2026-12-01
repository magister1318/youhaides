import assert from "node:assert/strict";
import { test } from "node:test";
import { DirectAttemptWindow, directRetryDelay, ParallelConnection, rememberDirect, selectedRemoteCandidate } from "../src/phone/connection.ts";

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

test("screen reporting reads the remote UDP address from the selected ICE pair", async () => {
  const stats = new Map([
    ["transport", { type: "transport", selectedCandidatePairId: "selected" }],
    ["selected", { type: "candidate-pair", remoteCandidateId: "remote" }],
    ["remote", { type: "remote-candidate", protocol: "udp", address: "203.0.113.15", port: 52345 }],
    ["other", { type: "remote-candidate", protocol: "udp", address: "192.168.0.2", port: 51234 }],
  ]);
  const pc = { getStats: async () => stats } as unknown as RTCPeerConnection;
  assert.deepEqual(await selectedRemoteCandidate(pc), { address: "203.0.113.15", port: 52345 });
  stats.delete("selected");
  assert.equal(await selectedRemoteCandidate(pc), undefined);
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
