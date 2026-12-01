import assert from "node:assert/strict";
import { test } from "node:test";
import { ParallelConnection, rememberDirect } from "../src/phone/connection.ts";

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
