import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultNotifications, digestItem, heldSummary, localFire, nextDaily, notificationPreferences, quietEnd } from "../src/notifications.ts";
import type { Thread } from "../src/types.ts";
const at = Date.parse;

test("next daily fire uses the stored zone and rolls the calendar at an exact fire", () => {
  assert.equal(nextDaily(at("2026-11-16T08:00Z"), "18:00", "Asia/Seoul"), at("2026-11-16T09:00Z"));
  assert.equal(nextDaily(at("2026-11-16T09:00Z"), "18:00", "Asia/Seoul"), at("2026-11-17T09:00Z"));
  assert.equal(nextDaily(at("2026-11-16T09:00Z"), "18:00", "America/New_York"), at("2026-11-16T23:00Z"));
});
test("a missing DST minute fires at the first valid minute", () => {
  assert.equal(localFire("2026-03-08", "02:30", "America/New_York"), at("2026-03-08T07:00Z"));
  assert.equal(nextDaily(at("2026-03-07T08:00Z"), "02:30", "America/New_York"), at("2026-03-08T07:00Z"));
  assert.equal(nextDaily(at("2026-03-08T07:00Z"), "02:30", "America/New_York"), at("2026-03-09T06:30Z"));
});
test("a repeated DST time fires once; quiet hours end at the last occurrence", () => {
  assert.equal(localFire("2026-11-01", "01:30", "America/New_York"), at("2026-11-01T05:30Z"));
  assert.equal(localFire("2026-11-01", "01:30", "America/New_York", true), at("2026-11-01T06:30Z"));
  assert.equal(nextDaily(at("2026-11-01T05:31Z"), "01:30", "America/New_York"), at("2026-11-02T06:30Z"));
  const p = defaultNotifications(); p.zone = "America/New_York"; p.quiet = { enabled: true, start: "22:00", end: "01:30", approvals: false };
  assert.equal(quietEnd(at("2026-11-01T05:45Z"), p), at("2026-11-01T06:30Z"), "holds even after the first occurrence of the end");
  assert.equal(quietEnd(at("2026-11-01T06:30Z"), p), null);
});
test("quiet intervals cross midnight, DST, and half-hour time zones", () => {
  const p = defaultNotifications(); p.zone = "America/New_York"; p.quiet.enabled = true;
  assert.equal(quietEnd(at("2026-03-08T04:00Z"), p), at("2026-03-08T12:00Z"));
  assert.equal(quietEnd(at("2026-03-08T12:00Z"), p), null);
  p.quiet = { enabled: true, start: "09:00", end: "17:00", approvals: false }; p.zone = "Asia/Kolkata";
  assert.equal(quietEnd(at("2026-11-16T08:00Z"), p), at("2026-11-16T11:30Z"));
  assert.equal(quietEnd(at("2026-11-16T03:29Z"), p), null);
  p.quiet.enabled = false; assert.equal(quietEnd(at("2026-11-16T08:00Z"), p), null);
});
test("preferences reject bad zones, times and ambiguous all-day quiet hours", () => {
  const p = defaultNotifications(); assert.deepEqual(notificationPreferences(p), p);
  for (const zone of ["Invalid/Zone", ""]) assert.throws(() => notificationPreferences({ ...p, zone }));
  assert.throws(() => notificationPreferences({ ...p, digest: { enabled: true, time: "24:00" } }));
  assert.throws(() => notificationPreferences({ ...p, quiet: { enabled: true, start: "10:00", end: "10:00" } }));
});
test("digest fixture classifies finished, waiting, failures and legacy queues without history", () => {
  const t: Thread = { id: "t", title: "작업", projectId: "p", kind: "worker", state: "done", stateSince: 20, updatedAt: 99, createdAt: 1, cwd: "", worktree: null, checklist: "", activeTurnId: null, codexThreadId: null };
  assert.deepEqual(digestItem(t, "프로젝트", 10)?.kinds, ["finished"]);
  assert.equal(digestItem(t, "프로젝트", 30), null, "renaming a completed thread does not count as finishing again");
  assert.deepEqual(digestItem({ ...t, state: "failed", stateSince: undefined }, "P", 30)?.kinds, ["failed"]);
  assert.deepEqual(digestItem({ ...t, state: "review", pendingInput: { text: "wait", images: [] } }, "P", 30)?.kinds, ["waiting", "queued"]);
  assert.deepEqual(digestItem({ ...t, state: "idle" }, "P", 30, true)?.kinds, ["waiting"]);
  assert.equal(heldSummary({ total: 4, approvals: 2, finished: 1, failed: 1 }), "알림 4건 · 완료 1 · 확인 필요 2 · 실패 1");
});
