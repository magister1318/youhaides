import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ATTENTION_STATUSES } from "../../../packages/core/src/schedule.ts";
import type { Project, Routine, RoutineRun, RoutineRunView, RoutineStatus, ScheduleErrorCode, Thread } from "../../../packages/core/src/types.ts";
import { catalogs, selectLanguage, t } from "../src/i18n/index.ts";
import { draftSchedule, initialDraft } from "../src/ScheduleEditor.tsx";
import {
  addMonths, attentionCount, calendarFor, canRunNow, inTab, monthGrid, moveDate, parseScheduleHash, routineRows, ruleText, runState,
  RUN_TONE, scheduleHash, sortRows, STATUS_TONE, timeText, weekOrder, weekStart, whenIn, zoneLabel,
} from "../src/scheduleView.ts";
import { reduceState, type YouhanessState } from "../src/useYouhaness.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-20T12:00:00Z");

function routine(id: string, extra: Partial<Routine> = {}): Routine {
  return { id, title: id, task: "do it", code: false, everyMinutes: 1440, nextAt: NOW + HOUR, revision: 1, ...extra };
}
function project(routines: Routine[], extra: Partial<Project> = {}): Project {
  return { id: "p1", name: "Product", instructions: "", coordinatorThreadId: "c1", createdAt: 0, routines, ...extra };
}
function thread(id: string, run: RoutineRun, state: Thread["state"] = "working"): Thread {
  return { id, projectId: "p1", kind: "worker", title: id, state, codexThreadId: null, activeTurnId: state === "working" ? "turn" : null, cwd: "", worktree: null, checklist: "", createdAt: 0, updatedAt: 0, routineRun: run };
}
const run = (routineId: string, extra: Partial<RoutineRun> = {}): RoutineRun => ({ routineId, revision: 1, scheduledAt: NOW - HOUR, requestedAt: NOW - HOUR, manual: false, skipped: 0, ...extra });

test("every status, run outcome, error, start result and kind has a label in all three languages", () => {
  const statuses = Object.keys(STATUS_TONE) as RoutineStatus[];
  assert.deepEqual(statuses.sort(), ["attention", "ended", "failed", "overdue", "paused", "running", "scheduled", "waiting", "waitingPc"]);
  const codes: ScheduleErrorCode[] = ["kind", "zone", "time", "date", "instance", "days", "day", "months", "until", "dayNotInMonths", "noFuture", "interval", "startAt", "titleEmpty", "titleTooLong", "taskEmpty", "taskTooLong", "duplicate", "notFound", "changed", "ended", "invalid"];
  const keys = [
    ...statuses.map((s) => `schedule.status.${s}`),
    ...Object.keys(RUN_TONE).map((s) => `schedule.run.${s}`),
    ...codes.map((c) => `schedule.error.${c}`),
    ...["started", "pending", "running", "blocked", "wake", "recent", "due", "changed", "ended", "paused", "notFound", "failed"].map((s) => `schedule.start.${s}`),
    ...["interval", "once", "daily", "weekdays", "weekly", "monthly"].map((k) => `schedule.kind.${k}`),
    ...["spawn", "delivery", "turn"].map((k) => `schedule.failure.${k}`),
    ...["pending", "running", "blocked", "wake"].map((k) => `schedule.skip.${k}`),
  ];
  for (const locale of ["ko", "en", "ja"] as const) {
    for (const key of keys) assert.ok((catalogs[locale] as Record<string, string>)[key], `${locale} ${key}`);
  }
  // Badges never rely on a translated label: the same status has the same tone everywhere.
  assert.equal(STATUS_TONE.failed, "danger");
  assert.equal(STATUS_TONE.overdue, "warn");
  assert.equal(STATUS_TONE.scheduled, "brand");
});

test("English and Japanese schedule strings have no Hangul", () => {
  for (const locale of ["en", "ja"] as const) {
    for (const [key, text] of Object.entries(catalogs[locale])) {
      if (key.startsWith("schedule.")) assert.doesNotMatch(text, /[가-힣]/, `${locale} ${key}`);
    }
  }
});

test("rows get their status from the last run, and the attention count follows ATTENTION_STATUSES", () => {
  const failed = routine("failed", { lastThreadId: "t-failed" });
  const waiting = routine("waiting", { lastThreadId: "t-wait" });
  const fresh = routine("fresh", { lastThreadId: "t-fresh" });
  const overdue = routine("overdue", { nextAt: NOW - 2 * HOUR });
  const paused = routine("paused", { paused: true, nextAt: NOW - 2 * HOUR });
  const ended = routine("ended", { ended: true });
  const removed = routine("removed", { removedRuns: [{ ...run("removed", { endedAt: NOW - HOUR, result: "failed", failure: "spawn" }), removedAt: NOW }] });
  const threads = [
    thread("t-failed", run("failed", { startedAt: NOW - HOUR, endedAt: NOW - HOUR / 2, result: "failed" }), "failed"),
    // Waiting for a PC for an hour: needs attention.
    thread("t-wait", run("waiting"), "idle"),
    // Waiting for a PC for a minute: not yet.
    thread("t-fresh", run("fresh", { requestedAt: NOW - 60_000 }), "idle"),
  ];
  const rows = routineRows([project([failed, waiting, fresh, overdue, paused, ended, removed])], threads, NOW);
  const status = Object.fromEntries(rows.map((r) => [r.routine.id, r.status]));
  assert.deepEqual(status, { failed: "failed", waiting: "attention", fresh: "waitingPc", overdue: "overdue", paused: "paused", ended: "ended", removed: "failed" });
  assert.equal(attentionCount([project([failed, waiting, fresh, overdue, paused, ended, removed])], threads, NOW), 3);
  assert.deepEqual(ATTENTION_STATUSES, ["attention", "failed"]);

  const tab = (name: Parameters<typeof inTab>[1]) => rows.filter((r) => inTab(r, name)).map((r) => r.routine.id);
  assert.deepEqual(tab("paused"), ["paused"]);
  assert.deepEqual(tab("ended"), ["ended"]);
  assert.deepEqual(tab("attention"), ["failed", "waiting", "removed"]);
  assert.equal(tab("active").length, 5);
  assert.equal(canRunNow(paused), false);
  assert.equal(canRunNow(ended), false);
  assert.equal(canRunNow(overdue), true);
  // Paused and ended routines sort after the coming ones.
  assert.deepEqual(sortRows(rows, "next").slice(-2).map((r) => r.routine.id).sort(), ["ended", "paused"]);
});

test("run history rows map to outcome states", () => {
  const view = (extra: Partial<RoutineRunView>): RoutineRunView => ({ ...run("r"), ...extra });
  assert.equal(runState(view({ legacy: true })), "legacy");
  assert.equal(runState(view({ attention: "delivery" })), "attention");
  assert.equal(runState(view({})), "waitingPc");
  assert.equal(runState(view({ startedAt: NOW }), "working"), "running");
  assert.equal(runState(view({ startedAt: NOW }), "blocked"), "attention");
  assert.equal(runState(view({ endedAt: NOW, result: "done" })), "done");
  assert.equal(runState(view({ endedAt: NOW, failure: "spawn" })), "failed");
  assert.equal(runState(view({ endedAt: NOW, result: "cancelled" })), "cancelled");
  assert.equal(runState(view({ removed: true })), "removed");
});

test("rules, times and dates read in the app's language and the routine's zone", () => {
  selectLanguage("en");
  assert.equal(ruleText({ everyMinutes: 1440, calendar: { kind: "weekly", zone: "Asia/Seoul", time: "09:00", days: [3, 1] } }), "Every Mon, Wed 9:00 AM");
  assert.equal(ruleText({ everyMinutes: 1440, calendar: { kind: "monthly", zone: "UTC", time: "18:00", day: 0 } }), "Monthly on the last day, 6:00 PM");
  assert.equal(ruleText({ everyMinutes: 360 }), "Every 6 hours");
  assert.equal(ruleText({ everyMinutes: 1440, calendar: { kind: "daily", zone: "UTC", time: "07:00", until: "2027-01-31" } }), "Daily 7:00 AM · until Jan 31, 2027");
  assert.match(whenIn(Date.parse("2026-12-21T00:00:00Z"), "Asia/Seoul", NOW), /Mon, Dec 21.*9:00\sAM/);
  assert.match(whenIn(Date.parse("2026-12-21T00:00:00Z"), "America/New_York", NOW), /Sun, Dec 20.*7:00\sPM/);
  assert.equal(zoneLabel("America/New_York"), "New York");
  selectLanguage("ja");
  assert.equal(timeText("09:05"), "9:05");
  assert.match(ruleText({ everyMinutes: 1440, calendar: { kind: "weekdays", zone: "UTC", time: "09:00" } }), /^平日/);
  selectLanguage("ko");
  assert.match(timeText("15:30"), /오후\s?3:30/);
  assert.equal(t("schedule.skipped", { count: 2 }), "2회 건너뜀");
  selectLanguage("en");
  assert.equal(t("schedule.attention_count", { count: 1 }), "1 schedule needs attention");
});

test("date picker grid and keys follow the locale's week", () => {
  assert.equal(weekStart("en"), 0);
  assert.equal(weekStart("ja"), 0);
  assert.deepEqual(weekOrder(1), [1, 2, 3, 4, 5, 6, 0]);
  // February 2026 starts on a Sunday.
  const sunday = monthGrid(2026, 2, 0);
  assert.equal(sunday[0]![0], "2026-02-01");
  assert.equal(sunday.length, 4);
  const monday = monthGrid(2026, 2, 1);
  assert.deepEqual(monday[0]!.slice(0, 7), [null, null, null, null, null, null, "2026-02-01"]);
  assert.ok(monday.every((row) => row.length === 7));
  assert.equal(moveDate("2026-02-28", "ArrowRight", 0), "2026-03-01");
  assert.equal(moveDate("2026-02-04", "ArrowUp", 0), "2026-01-28");
  assert.equal(moveDate("2026-02-04", "Home", 0), "2026-02-01");
  assert.equal(moveDate("2026-02-04", "End", 1), "2026-02-08");
  assert.equal(moveDate("2026-01-31", "PageDown", 0), "2026-02-28");
  assert.equal(addMonths("2028-03-31", -1), "2028-02-29");
  assert.equal(moveDate("2026-02-04", "a", 0), undefined);
});

test("editor preview matches daylight saving and month-end rules", () => {
  const base = initialDraft(undefined, "p1", NOW);
  // E02: New York 02:30 daily skips to 03:00 on the spring-forward day.
  const ny = draftSchedule({ ...base, title: "x", task: "y", mode: "daily", zone: "America/New_York", time: "02:30" }, undefined, Date.parse("2026-03-07T12:00:00Z"));
  assert.deepEqual(ny.times.map((at) => new Date(at).toISOString()), ["2026-03-08T07:00:00.000Z", "2026-03-09T06:30:00.000Z", "2026-03-10T06:30:00.000Z"]);
  assert.equal(ny.dst, true);
  // Seoul has no daylight saving.
  const seoul = draftSchedule({ ...base, mode: "daily", zone: "Asia/Seoul", time: "02:30" }, undefined, Date.parse("2026-03-07T12:00:00Z"));
  assert.equal(seoul.dst, false);
  // E03: the last day of February 2028.
  const last = draftSchedule({ ...base, mode: "monthly", zone: "UTC", time: "18:00", day: 0 }, undefined, Date.parse("2028-02-01T00:00:00Z"));
  assert.equal(new Date(last.times[0]!).toISOString(), "2028-02-29T18:00:00.000Z");
  const thirtyFirst = draftSchedule({ ...base, mode: "monthly", zone: "UTC", time: "09:00", day: 31 }, undefined, Date.parse("2026-02-01T00:00:00Z"));
  assert.equal(new Date(thirtyFirst.times[0]!).toISOString(), "2026-03-31T09:00:00.000Z");
  // A once-rule in the repeated hour offers the instance choice.
  const overlap = draftSchedule({ ...base, mode: "once", zone: "America/New_York", time: "01:30", date: "2026-11-01" }, undefined, Date.parse("2026-10-01T00:00:00Z"));
  assert.equal(overlap.overlap, true);
  assert.equal(new Date(overlap.times[0]!).toISOString(), "2026-11-01T05:30:00.000Z");
  const later = draftSchedule({ ...base, mode: "once", zone: "America/New_York", time: "01:30", date: "2026-11-01", instance: "later" }, undefined, Date.parse("2026-10-01T00:00:00Z"));
  assert.equal(new Date(later.times[0]!).toISOString(), "2026-11-01T06:30:00.000Z");
  // Errors come back as codes.
  assert.equal(draftSchedule({ ...base, mode: "weekly", days: [] }, undefined, NOW).error, "days");
  assert.equal(draftSchedule({ ...base, mode: "monthly", day: 31, months: [2] }, undefined, NOW).error, "dayNotInMonths");
  assert.equal(draftSchedule({ ...base, mode: "once", date: "2020-01-01" }, undefined, NOW).error, "noFuture");
  assert.equal(draftSchedule({ ...base, mode: "daily", zone: "Mars/Base" }, undefined, NOW).error, "zone");
  assert.equal(draftSchedule({ ...base, mode: "interval", everyHours: 0.1 }, routine("r"), NOW).error, "interval");
  // Fields a kind does not use are not sent.
  assert.deepEqual(calendarFor({ kind: "daily", zone: "UTC", time: "09:00", days: [1], day: 3, date: "2027-01-01", months: [] }), { kind: "daily", zone: "UTC", time: "09:00" });
});

test("an interval routine opens as an interval and is not converted", () => {
  const r = routine("legacy", { everyMinutes: 360, nextAt: NOW + HOUR });
  const d = initialDraft(r, "p1", NOW);
  assert.equal(d.mode, "interval");
  assert.equal(d.everyHours, 6);
  const plan = draftSchedule(d, r, NOW);
  assert.deepEqual(plan.times, [NOW + HOUR, NOW + 7 * HOUR, NOW + 13 * HOUR]);
});

test("schedule links round-trip", () => {
  const hash = scheduleHash("p 1", "r/2");
  assert.deepEqual(parseScheduleHash(hash), { projectId: "p 1", routineId: "r/2" });
  assert.equal(parseScheduleHash("#thread=abc"), undefined);
  assert.equal(parseScheduleHash("#pair=xyz"), undefined);
});

test("run history pages: the newest page refreshes without dropping older pages", () => {
  const rv = (at: number): RoutineRunView => ({ ...run("r"), requestedAt: at, scheduledAt: at, threadId: `t${at}` });
  let s = { routineRuns: {}, routineReplies: {} } as unknown as YouhanessState;
  s = reduceState(s, { type: "routineRuns", projectId: "p", routineId: "r", runs: [rv(50), rv(40)], hasMore: true });
  s = reduceState(s, { type: "routineRuns", projectId: "p", routineId: "r", before: 40, runs: [rv(30), rv(20)], hasMore: false });
  assert.deepEqual(s.routineRuns.r!.runs.map((x) => x.requestedAt), [50, 40, 30, 20]);
  s = reduceState(s, { type: "routineRuns", projectId: "p", routineId: "r", runs: [rv(60), rv(50)], hasMore: true });
  assert.deepEqual(s.routineRuns.r!.runs.map((x) => x.requestedAt), [60, 50, 40, 30, 20]);
  assert.equal(s.routineRuns.r!.hasMore, false);
  s = reduceState(s, { type: "routineOpResult", requestId: "q", projectId: "p", ok: false, code: "changed" });
  assert.equal(s.routineReplies.q?.type, "routineOpResult");
});

/** WCAG contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

test("badge colours have at least 4.5:1 contrast in light and dark themes", () => {
  // The badge tokens live with the theme tokens.
  const css = readFileSync(new URL("../src/styles/base.css", import.meta.url), "utf8");
  const blocks = [...css.matchAll(/\{([^{}]*--sched-brand-fg:[^{}]*)\}/g)].map((m) => m[1]!);
  assert.equal(blocks.length, 3, "light, dark (system) and dark (chosen)");
  for (const block of blocks) {
    const vars = Object.fromEntries([...block.matchAll(/--sched-(\w+)-(fg|bg):\s*(#[0-9a-f]{6})/g)].map((m) => [`${m[1]}-${m[2]}`, m[3]!]));
    for (const tone of ["brand", "ok", "run", "warn", "danger", "neutral"]) {
      const ratio = contrast(vars[`${tone}-fg`]!, vars[`${tone}-bg`]!);
      assert.ok(ratio >= 4.5, `${tone} ${ratio.toFixed(2)}`);
    }
  }
});
