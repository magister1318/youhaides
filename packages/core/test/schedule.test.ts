import assert from "node:assert/strict";
import { test } from "node:test";
import { advance, cleanCalendar, deviceZone, dueSlots, instants, nextRun, offsetChanges, preview, routineStatus, ScheduleError, validateCalendar, wallMinute } from "../src/schedule.ts";
import type { Routine, ScheduleCalendar } from "../src/types.ts";

/**
 * Calendar rules (PRD 1.5.0 E01-E03). Every expectation is in the rule's own zone, so the file
 * passes whatever TZ the process runs in (run it with TZ=Asia/Seoul, America/New_York,
 * Europe/Berlin and Australia/Lord_Howe).
 */

const at = (iso: string) => Date.parse(iso);
const local = (ms: number | undefined, zone: string) => (ms === undefined ? undefined : wallMinute(ms, zone));
const code = (fn: () => unknown) => {
  try { fn(); } catch (err) { return err instanceof ScheduleError ? err.code : `not a ScheduleError: ${err}`; }
  return "accepted";
};

test("E01: new rules default to the device zone, which is the process zone", () => {
  assert.equal(deviceZone(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  validateCalendar({ kind: "daily", zone: deviceZone(), time: "09:00" });
});

test("E01: impossible rules are refused with a code, quickly", () => {
  const started = performance.now();
  assert.equal(code(() => validateCalendar({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 31, months: [2] })), "dayNotInMonths");
  assert.equal(code(() => validateCalendar({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 31, months: [4, 6, 9, 11] })), "dayNotInMonths");
  assert.equal(code(() => validateCalendar({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 30, months: [2] })), "dayNotInMonths");
  assert.equal(code(() => validateCalendar({ kind: "once", zone: "Asia/Seoul", time: "09:00", date: "2026-02-30" })), "date");
  assert.equal(code(() => validateCalendar({ kind: "daily", zone: "Asia/Seoul", time: "09:00", until: "2026-02-30" })), "until");
  assert.equal(code(() => validateCalendar({ kind: "daily", zone: "Mars/Base", time: "09:00" })), "zone");
  assert.equal(code(() => validateCalendar({ kind: "daily", zone: "Asia/Seoul", time: "25:00" })), "time");
  assert.equal(code(() => validateCalendar({ kind: "daily", zone: "Asia/Seoul", time: "9:00" })), "time");
  assert.equal(code(() => validateCalendar({ kind: "weekly", zone: "Asia/Seoul", time: "09:00", days: [] })), "days");
  assert.equal(code(() => validateCalendar({ kind: "weekly", zone: "Asia/Seoul", time: "09:00", days: [7] })), "days");
  assert.equal(code(() => validateCalendar({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 32 })), "day");
  assert.equal(code(() => validateCalendar({ kind: "daily", zone: "Asia/Seoul", time: "09:00", months: [13] })), "months");
  assert.equal(code(() => validateCalendar({ kind: "hourly" as never, zone: "Asia/Seoul", time: "09:00" })), "kind");
  assert.equal(code(() => cleanCalendar({ kind: "once", zone: "Asia/Seoul", time: "09:00", date: "2026-02-28", until: "2026-03-01" })), "until");
  // A rule that ends before it starts has no run; that is decided against the clock, not refused here.
  assert.equal(nextRun({ kind: "weekly", zone: "Asia/Seoul", time: "09:00", days: [1], months: [3], until: "2026-01-01" }, at("2026-06-01T00:00Z")), undefined);
  assert.equal(nextRun({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 29, months: [2], until: "2027-12-31" }, at("2026-06-01T00:00Z")), undefined);
  const ms = performance.now() - started;
  assert.ok(ms < 200, `validation took ${ms} ms`);
});

test("E01: rules keep only their fields in a fixed order", () => {
  assert.deepEqual(cleanCalendar({ kind: "weekly", zone: "Europe/Berlin", time: "07:00", days: [5, 1], until: "" }), { kind: "weekly", zone: "Europe/Berlin", time: "07:00", days: [1, 5] });
});

test("E01: daily, weekdays, weekly, monthly and once", () => {
  const z = "Asia/Seoul";
  const fri = at("2026-12-18T12:00Z"); // Friday 21:00 in Seoul
  assert.equal(local(nextRun({ kind: "daily", zone: z, time: "09:00" }, fri), z), "2026-12-19T09:00");
  assert.equal(local(nextRun({ kind: "weekdays", zone: z, time: "09:00" }, fri), z), "2026-12-21T09:00");
  assert.equal(local(nextRun({ kind: "weekly", zone: z, time: "09:00", days: [0, 3] }, fri), z), "2026-12-20T09:00");
  assert.equal(local(nextRun({ kind: "monthly", zone: z, time: "09:00", day: 1 }, fri), z), "2027-01-01T09:00");
  assert.equal(local(nextRun({ kind: "once", zone: z, time: "09:00", date: "2027-01-05" }, fri), z), "2027-01-05T09:00");
  assert.equal(nextRun({ kind: "once", zone: z, time: "09:00", date: "2026-12-01" }, fri), undefined);
  // until is inclusive.
  assert.equal(local(nextRun({ kind: "daily", zone: z, time: "09:00", until: "2026-12-19" }, fri), z), "2026-12-19T09:00");
  assert.equal(nextRun({ kind: "daily", zone: z, time: "09:00", until: "2026-12-19" }, at("2026-12-19T00:00Z")), undefined);
  // months restricts any kind.
  assert.equal(local(nextRun({ kind: "daily", zone: z, time: "09:00", months: [3] }, fri), z), "2027-03-01T09:00");
});

test("E02: New York daylight saving: a skipped time runs at the next valid minute, a repeated time once", () => {
  const z = "America/New_York";
  const c: ScheduleCalendar = { kind: "daily", zone: z, time: "02:30" };
  const gap = nextRun(c, at("2026-03-07T12:00Z"))!;
  assert.equal(local(gap, z), "2026-03-08T03:00");
  assert.equal(local(nextRun(c, gap), z), "2026-03-09T02:30");
  const fall: ScheduleCalendar = { ...c, time: "01:30" };
  const first = nextRun(fall, at("2026-10-31T12:00Z"))!;
  assert.equal(first, at("2026-11-01T05:30Z"), "the earlier (daylight) instance");
  assert.equal(local(nextRun(fall, first), z), "2026-11-02T01:30", "the repeated hour runs once");
  // A once-rule in the repeated hour runs once, at the instance it chose.
  const once: ScheduleCalendar = { kind: "once", zone: z, time: "01:30", date: "2026-11-01" };
  assert.equal(nextRun(once, at("2026-10-01T00:00Z")), at("2026-11-01T05:30Z"));
  assert.equal(nextRun({ ...once, instance: "later" }, at("2026-10-01T00:00Z")), at("2026-11-01T06:30Z"));
  assert.equal(nextRun(once, at("2026-11-01T05:30Z")), undefined);
  assert.deepEqual(instants("2026-11-01T01:30", z), [at("2026-11-01T05:30Z"), at("2026-11-01T06:30Z")]);
  assert.deepEqual(instants("2026-03-08T02:30", z), []);
  // The preview warns that the clock changes between runs.
  const r = { calendar: { kind: "daily", zone: z, time: "09:00" } as ScheduleCalendar, everyMinutes: 1440, nextAt: nextRun({ kind: "daily", zone: z, time: "09:00" }, at("2026-03-06T00:00Z"))! };
  const next3 = preview(r);
  assert.deepEqual(next3.map((t) => local(t, z)), ["2026-03-06T09:00", "2026-03-07T09:00", "2026-03-08T09:00"]);
  assert.equal(offsetChanges(next3, z), true);
});

test("E02: Seoul has no daylight saving: 09:00 is always 00:00 UTC", () => {
  const c: ScheduleCalendar = { kind: "daily", zone: "Asia/Seoul", time: "09:00" };
  let t = at("2026-01-01T00:00Z");
  for (let i = 0; i < 400; i++) {
    t = nextRun(c, t)!;
    assert.equal(new Date(t).toISOString().slice(11, 16), "00:00");
  }
});

test("E02: Berlin and Lord Howe (30-minute daylight saving)", () => {
  const berlin = "Europe/Berlin";
  assert.equal(local(nextRun({ kind: "daily", zone: berlin, time: "02:30" }, at("2026-03-28T12:00Z")), berlin), "2026-03-29T03:00");
  const back = nextRun({ kind: "daily", zone: berlin, time: "02:30" }, at("2026-10-24T12:00Z"))!;
  assert.equal(back, at("2026-10-25T00:30Z"));
  assert.equal(local(nextRun({ kind: "daily", zone: berlin, time: "02:30" }, back), berlin), "2026-10-26T02:30");
  const lh = "Australia/Lord_Howe";
  // 2026-10-04 02:00 jumps to 02:30.
  assert.equal(local(nextRun({ kind: "daily", zone: lh, time: "02:15" }, at("2026-10-03T00:00Z")), lh), "2026-10-04T02:30");
  // 2026-04-05 02:00 goes back to 01:30, so 01:45 happens twice; it runs once.
  const twice = nextRun({ kind: "daily", zone: lh, time: "01:45" }, at("2026-04-04T00:00Z"))!;
  assert.equal(twice, at("2026-04-04T14:45Z"));
  assert.equal(local(nextRun({ kind: "daily", zone: lh, time: "01:45" }, twice), lh), "2026-04-06T01:45");
});

test("E03: month ends and leap years", () => {
  const z = "America/New_York";
  assert.equal(local(nextRun({ kind: "monthly", zone: z, time: "09:00", day: 0 }, at("2028-02-01T00:00Z")), z), "2028-02-29T09:00");
  assert.equal(local(nextRun({ kind: "monthly", zone: z, time: "09:00", day: 0 }, at("2027-02-01T00:00Z")), z), "2027-02-28T09:00");
  assert.equal(local(nextRun({ kind: "monthly", zone: z, time: "09:00", day: 31 }, at("2026-02-01T00:00Z")), z), "2026-03-31T09:00");
  const started = performance.now();
  const leap = nextRun({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 29, months: [2] }, at("2026-06-01T00:00Z"));
  assert.equal(local(leap, "Asia/Seoul"), "2028-02-29T09:00");
  assert.equal(local(nextRun({ kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 29, months: [2] }, leap!), "Asia/Seoul"), "2032-02-29T09:00");
  assert.ok(performance.now() - started < 200);
});

test("advance and dueSlots: missed slots count once each, the next slot is after now", () => {
  const hour = 3_600_000;
  const interval = { everyMinutes: 60, nextAt: at("2026-01-01T00:00Z") };
  const now = interval.nextAt + 5 * hour + 10;
  assert.equal(advance(interval, now), interval.nextAt + 6 * hour);
  assert.deepEqual(dueSlots(interval, interval.nextAt, now).total, 6);
  const daily = { calendar: { kind: "daily", zone: "Europe/Berlin", time: "08:00" } as ScheduleCalendar, everyMinutes: 1440, nextAt: at("2026-01-01T07:00Z") };
  const later = at("2026-01-04T12:00Z");
  const due = dueSlots(daily, daily.nextAt, later);
  assert.equal(due.total, 4);
  assert.equal(local(advance(daily, later), "Europe/Berlin"), "2026-01-05T08:00");
  // A calendar outage counts at most 100 slots.
  assert.equal(dueSlots(daily, daily.nextAt, at("2027-01-01T00:00Z")).total, 100);
  // A once-rule has nothing after its run.
  assert.equal(advance({ calendar: { kind: "once", zone: "UTC", time: "08:00", date: "2026-01-01" }, everyMinutes: 1440, nextAt: at("2026-01-01T08:00Z") }, at("2026-01-01T08:00Z")), undefined);
});

test("routineStatus: waiting for a PC needs attention after 15 minutes; legacy runs never count", () => {
  const now = at("2026-06-01T00:00Z");
  const r: Routine = { id: "r", title: "t", task: "x", code: false, everyMinutes: 60, nextAt: now + 1000, revision: 1 };
  const run = { routineId: "r", revision: 1, scheduledAt: now, requestedAt: now - 60_000, manual: false, skipped: 0 };
  assert.equal(routineStatus(r, run, { state: "working", activeTurnId: null }, now), "waitingPc");
  assert.equal(routineStatus(r, { ...run, requestedAt: now - 16 * 60_000 }, { state: "working", activeTurnId: null }, now), "attention");
  assert.equal(routineStatus(r, { ...run, startedAt: now }, { state: "working", activeTurnId: "t" }, now), "running");
  assert.equal(routineStatus(r, { ...run, startedAt: now, endedAt: now, result: "failed" }, undefined, now), "failed");
  assert.equal(routineStatus(r, { ...run, legacy: true }, { state: "working", activeTurnId: "t" }, now), "scheduled");
  assert.equal(routineStatus({ ...r, paused: true }, undefined, undefined, now), "paused");
  assert.equal(routineStatus({ ...r, nextAt: now - 1 }, undefined, undefined, now), "overdue");
  assert.equal(routineStatus({ ...r, ended: true }, undefined, undefined, now), "ended");
});
