import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "../src/codex/appServer.ts";
import { handleCommand } from "../src/commands.ts";
import { createLocalOrchestrator, keepRoutinesBackup } from "../src/local.ts";
import { Orchestrator } from "../src/orchestrator.ts";
import { wallMinute } from "../src/schedule.ts";
import { Store } from "../src/store.ts";
import type { Project, Routine, RoutineDraft, RoutineOp, Thread, UiEvent } from "../src/types.ts";

/**
 * Routine runs (PRD 1.5.0 E04-E12, P02, data migration): per-routine changes with revisions,
 * slot reservation, the overlap guard, missed slots, "run now", cancelling runs on changes,
 * run history, held deliveries and 1.4.0 data. Assertions check codes, not wording.
 */

const here = dirname(fileURLToPath(import.meta.url));
let codex: CodexAppServer;
let orch: Orchestrator;

before(async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-schedule-runs-"));
  codex = new CodexAppServer({ command: [process.execPath, "--import", "tsx", join(here, "mock-app-server.ts")] });
  await codex.start();
  ({ orch } = await createLocalOrchestrator(codex, { dataDir, ephemeral: true, timers: false }));
});

after(() => codex.stop());

const HOUR = 3_600_000;
const ctx = () => (orch as any).context;
const routine = (p: Project, rid: string) => orch.store.project(p.id)!.routines!.find((r) => r.id === rid)!;
const runs = (p: Project) => orch.store.threadsOf(p.id).filter((t) => t.routineRun);
const coordinatorNotes = (p: Project) => orch.store.messagesOf(orch.store.project(p.id)!.coordinatorThreadId).filter((m) => m.author === "system" && !m.threadRef);

function waitFor<T>(pred: () => T | undefined | false): Promise<T> {
  return new Promise((resolve, reject) => {
    const check = () => { try { const v = pred(); if (v) { cleanup(); resolve(v); } } catch (e) { cleanup(); reject(e); } };
    const changed = () => queueMicrotask(check);
    const timeout = setTimeout(() => { cleanup(); reject(new Error("timed out")); }, 10_000);
    const cleanup = () => { clearTimeout(timeout); orch.off("event", changed); };
    orch.on("event", changed);
    check();
  });
}

/** A project whose runs stay queued (no PC picks them up) with one hourly routine. */
async function offline(name: string, extra: Partial<RoutineDraft> = {}): Promise<{ p: Project; id: string; first: number; restore: () => void }> {
  const p = await orch.createProject({ name });
  const first = Math.ceil((Date.now() + HOUR) / 60_000) * 60_000;
  const r = orch.routineOp(p.id, { op: "add", routine: { title: name, task: "/say done", code: false, everyMinutes: 60, startAt: first, ...extra } })!;
  const old = ctx().runnerFor;
  ctx().runnerFor = (t: Thread) => (t.projectId === p.id ? null : old(t));
  return { p, id: r.id, first, restore: () => { ctx().runnerFor = old; } };
}

/** A run that started and is now in `state`. */
function started(t: Thread, at: number, state: Thread["state"], turn: string | null = null) {
  delete t.pendingInputs;
  t.routineRun!.startedAt = at;
  t.activeTurnId = turn;
  t.state = state;
}

test("E04: routines change one at a time with revisions; stale pages get `changed`", async () => {
  const p = await orch.createProject({ name: "ops" });
  const startAt = Date.now() + 2 * HOUR;
  const added = orch.routineOp(p.id, { op: "add", routine: { title: "a", task: "t", code: false, everyMinutes: 60, startAt, nextAt: 1, lastRunAt: 5 } as never })!;
  assert.equal(added.revision, 1);
  assert.equal(added.nextAt, startAt, "nextAt comes from the rule, not from the page");
  assert.equal(added.lastRunAt, undefined);
  assert.deepEqual(added.changes?.map((c) => [c.by, c.kind]), [["person", "add"]]);
  // An agent adds a routine while a page has the settings open.
  const agents = orch.routineOp(p.id, { op: "add", routine: { title: "b", task: "t", code: false, calendar: { kind: "daily", zone: "Europe/Berlin", time: "07:00" } } }, "agent")!;
  assert.equal(agents.createdBy, "agent");
  // The stale page saves its old whole list: nothing is deleted, nothing moves back.
  orch.updateProject(p.id, { routines: [{ ...added, nextAt: Date.now() - HOUR, paused: true }] });
  const list = orch.store.project(p.id)!.routines!;
  assert.deepEqual(list.map((r) => r.id), [added.id, agents.id]);
  assert.equal(list[0]!.nextAt, startAt);
  assert.equal(list[0]!.paused, true, "an old page may still pause");
  assert.equal(list[0]!.revision, 2);
  // An update with the revision the page saw before the pause is refused.
  assert.throws(() => orch.routineOp(p.id, { op: "update", id: added.id, revision: 1, fields: { title: "new" } }), { code: "changed" });
  assert.throws(() => orch.routineOp(p.id, { op: "delete", id: agents.id, revision: 0 }), { code: "changed" });
  const renamed = orch.routineOp(p.id, { op: "update", id: added.id, revision: 2, fields: { title: "new" } })!;
  assert.equal(renamed.revision, 3);
  assert.equal(renamed.nextAt, startAt, "an edit that keeps the timing keeps nextAt");
  // A past start moves to the next slot on its grid, never into the past.
  const moved = orch.routineOp(p.id, { op: "update", id: added.id, revision: 3, fields: { startAt: Date.now() - 90 * 60_000 } })!;
  assert.ok(moved.nextAt > Date.now() && moved.nextAt <= Date.now() + HOUR);
  assert.equal(orch.routineOp(p.id, { op: "resume", id: added.id })!.paused, undefined);
  assert.equal(orch.routineOp(p.id, { op: "delete", id: agents.id, revision: agents.revision }), undefined);
  assert.equal(orch.store.project(p.id)!.routines!.length, 1);
  assert.ok(routine(p, added.id).changes!.length <= 5);
});

test("E11 E01: too long, empty, duplicate and impossible routines are refused with codes", async () => {
  const p = await orch.createProject({ name: "refusals" });
  const add = (routine: object) => () => orch.routineOp(p.id, { op: "add", routine: { title: "x", task: "t", code: false, everyMinutes: 60, ...routine } as never });
  assert.throws(add({ title: "a".repeat(81) }), { code: "titleTooLong" });
  assert.throws(add({ task: "a".repeat(4001) }), { code: "taskTooLong" });
  assert.throws(add({ title: " " }), { code: "titleEmpty" });
  assert.throws(add({ everyMinutes: 14 }), { code: "interval" });
  assert.throws(add({ calendar: { kind: "monthly", zone: "Asia/Seoul", time: "09:00", day: 31, months: [2] } }), { code: "dayNotInMonths" });
  assert.throws(add({ calendar: { kind: "daily", zone: "Mars/Base", time: "09:00" } }), { code: "zone" });
  assert.throws(add({ calendar: { kind: "once", zone: "Asia/Seoul", time: "09:00", date: "2020-01-01" } }), { code: "noFuture" });
  assert.equal(orch.store.project(p.id)!.routines, undefined, "nothing was saved");
  add({ title: "a".repeat(80), startAt: Date.now() + HOUR })();
  assert.throws(add({ title: "a".repeat(80), startAt: Date.now() + HOUR }), { code: "duplicate" });
  // A calendar without a zone uses this device's zone.
  const r = orch.routineOp(p.id, { op: "add", routine: { title: "z", task: "t", code: false, calendar: { kind: "daily", time: "09:00" } as never } })!;
  assert.equal(r.calendar!.zone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(wallMinute(r.nextAt, r.calendar!.zone).slice(11), "09:00");
});

test("E05: a slot is reserved before its thread is made; the same slot twice starts one thread", async () => {
  const { p, id, first, restore } = await offline("reserve");
  try {
    const [a, b] = await Promise.all([orch.startRoutine(p.id, id, { at: first }), orch.startRoutine(p.id, id, { at: first })]);
    assert.deepEqual([a.result, b.result].sort(), ["changed", "started"]);
    assert.equal(runs(p).length, 1);
    assert.equal(routine(p, id).nextAt, first + HOUR);
  } finally { restore(); }
});

test("E05: a run whose thread cannot be made is kept as a failure", async () => {
  const { p, id, first, restore } = await offline("spawn fails");
  const spawn = ctx().spawnWorker;
  ctx().spawnWorker = async () => { throw new Error("no folder"); };
  try {
    assert.equal((await orch.startRoutine(p.id, id, { at: first })).result, "failed");
    const r = routine(p, id);
    assert.equal(r.nextAt, first + HOUR, "the slot is spent, not repeated");
    assert.equal(r.removedRuns?.[0]?.failure, "spawn");
    assert.equal(r.removedRuns?.[0]?.result, "failed");
    assert.equal(orch.routineRuns(p.id, id).runs[0]?.failure, "spawn");
  } finally { ctx().spawnWorker = spawn; restore(); }
});

test("E06: an open run holds later slots with a reason; a waiting-on-person run tells the coordinator once", async () => {
  const { p, id, first, restore } = await offline("overlap");
  try {
    const t = await orch.runRoutine(p.id, id, first);
    // Waiting for a PC: merged, no notice.
    await orch.runRoutine(p.id, id, first + HOUR);
    assert.deepEqual(t.routineRun!.skips, [{ at: first + HOUR, reason: "pending" }]);
    started(t, first + HOUR + 1, "working", "turn-1");
    assert.equal((await orch.startRoutine(p.id, id, { at: first + 2 * HOUR })).result, "running");
    started(t, first + 1, "blocked");
    const before = coordinatorNotes(p).length;
    await orch.runRoutine(p.id, id, first + 3 * HOUR);
    await orch.runRoutine(p.id, id, first + 4 * HOUR);
    assert.equal(runs(p).length, 1, "no new thread while the run is open");
    assert.deepEqual(t.routineRun!.skips!.map((s) => s.reason), ["blocked", "blocked", "running", "pending"]);
    assert.equal(t.routineRun!.skipped, 4);
    assert.equal(coordinatorNotes(p).length - before, 1, "told once per run");
    const coord = orch.store.messagesOf(orch.store.project(p.id)!.coordinatorThreadId);
    assert.ok(coord.some((m) => m.threadRef === t.id));
    assert.equal(routine(p, id).nextAt, first + 5 * HOUR);
    t.state = "idle";
    t.wake = { at: first + 10 * HOUR, note: "later" };
    assert.equal((await orch.startRoutine(p.id, id, { at: first + 5 * HOUR })).result, "wake");
    // Once ended, the person talking on in the thread holds nothing.
    delete t.wake;
    t.routineRun!.endedAt = first + 5 * HOUR + 1;
    t.routineRun!.result = "done";
    t.state = "working";
    t.activeTurnId = "follow-up";
    const next = await orch.runRoutine(p.id, id, first + 6 * HOUR);
    assert.notEqual(next.id, t.id);
  } finally { restore(); }
});

test("E06: skips keep the newest 50 while the count goes on", async () => {
  const { p, id, first, restore } = await offline("many skips");
  try {
    const t = await orch.runRoutine(p.id, id, first);
    started(t, first + 1, "working", "long");
    await orch.runRoutine(p.id, id, first + 80 * HOUR);
    assert.equal(t.routineRun!.skipped, 80);
    assert.equal(t.routineRun!.skips!.length, 50);
    assert.equal(t.routineRun!.skips![0]!.at, first + 80 * HOUR);
  } finally { restore(); }
});

test("E07: missed slots run once; the rest count as skipped; the next slot is after now", async () => {
  const { p, id, first, restore } = await offline("missed");
  try {
    const now = first + 5 * HOUR + 10;
    const t = await orch.runRoutine(p.id, id, now);
    assert.equal(runs(p).length, 1);
    assert.equal(t.routineRun!.skipped, 5);
    assert.equal(t.routineRun!.scheduledAt, first);
    assert.equal(routine(p, id).nextAt, first + 6 * HOUR);
    // Calendar routines count missed slots too (at most 100).
    const cal = orch.routineOp(p.id, { op: "add", routine: { title: "daily", task: "/say d", code: false, calendar: { kind: "daily", zone: "America/New_York", time: "08:00" } } })!;
    const later = cal.nextAt + 3 * 24 * HOUR + 60_000;
    const c = await orch.runRoutine(p.id, cal.id, later);
    assert.equal(c.routineRun!.skipped, 3);
    assert.ok(routine(p, cal.id).nextAt > later);
    assert.equal(wallMinute(routine(p, cal.id).nextAt, "America/New_York").slice(11), "08:00");
  } finally { restore(); }
});

test("E08: run now answers why nothing started; one request starts one run; it never moves the schedule", async () => {
  const { p, id, restore } = await offline("run now", { everyMinutes: 24 * 60 });
  try {
    const replies: UiEvent[] = [];
    const send = (requestId: string, revision?: number) => handleCommand(orch, { type: "runRoutine", projectId: p.id, routineId: id, requestId, ...(revision !== undefined ? { revision } : {}) }, (e) => replies.push(e));
    const last = () => replies.at(-1) as Extract<UiEvent, { type: "routineRun" }>;
    const nextAt = routine(p, id).nextAt;
    await send("one");
    assert.equal(last().result, "started");
    const t = orch.store.thread(last().threadId!)!;
    assert.equal(t.routineRun!.manual, true);
    await send("one");
    assert.equal(last().result, "started");
    assert.equal(last().threadId, t.id);
    assert.equal(runs(p).length, 1);
    await send("two");
    assert.equal(last().result, "recent");
    routine(p, id).lastRunAt = Date.now() - 2 * 60_000;
    await send("three");
    assert.equal(last().result, "pending");
    started(t, Date.now(), "working", "turn");
    await send("four");
    assert.equal(last().result, "running");
    await send("five", 99);
    assert.equal(last().result, "changed");
    t.routineRun!.endedAt = Date.now();
    assert.equal(routine(p, id).nextAt, nextAt, "run now never moves the schedule");
    routine(p, id).nextAt = Date.now() + 30_000;
    await send("six");
    assert.equal(last().result, "due");
    orch.routineOp(p.id, { op: "pause", id });
    await send("seven");
    assert.equal(last().result, "paused");
    assert.equal(runs(p).length, 1);
    // Run now uses up a once-rule; afterwards it has ended.
    const once = orch.routineOp(p.id, { op: "add", routine: { title: "once", task: "/say o", code: false, calendar: { kind: "once", zone: "UTC", time: "12:00", date: new Date(Date.now() + 3 * 24 * HOUR).toISOString().slice(0, 10) } } })!;
    assert.equal((await orch.startRoutine(p.id, once.id, { requestId: "o1" })).result, "started");
    assert.equal(routine(p, once.id).ended, true);
    assert.equal((await orch.startRoutine(p.id, once.id, { requestId: "o2" })).result, "ended");
    assert.equal((await orch.startRoutine(p.id, once.id, { requestId: "o1" })).result, "started", "a resent request still gets its answer");
    assert.throws(() => orch.routineOp(p.id, { op: "pause", id: once.id }), { code: "ended" });
  } finally { restore(); }
});

test("E09: a change cancels scheduled runs not yet handed to a PC; run-now survives pause and resume", async () => {
  const { p, id, first, restore } = await offline("reconcile");
  try {
    const manual = (await orch.startRoutine(p.id, id, { requestId: "m" })).thread!;
    orch.routineOp(p.id, { op: "pause", id });
    assert.equal(manual.routineRun!.endedAt, undefined, "run now survives a pause");
    orch.routineOp(p.id, { op: "resume", id });
    assert.equal(manual.routineRun!.endedAt, undefined, "and a resume");
    assert.equal(manual.routineRun!.revision, routine(p, id).revision);
    orch.routineOp(p.id, { op: "update", id, revision: routine(p, id).revision!, fields: { task: "/say changed" } });
    assert.equal(manual.routineRun!.result, "cancelled", "an edit cancels it");
    assert.equal(manual.pendingInputs, undefined);
    const scheduled = await orch.runRoutine(p.id, id, first);
    assert.notEqual(scheduled.id, manual.id);
    orch.routineOp(p.id, { op: "pause", id });
    assert.equal(scheduled.routineRun!.result, "cancelled");
    assert.equal(scheduled.state, "idle");
    orch.routineOp(p.id, { op: "resume", id });
    const again = await orch.runRoutine(p.id, id, routine(p, id).nextAt);
    orch.routineOp(p.id, { op: "delete", id });
    assert.equal(again.routineRun!.result, "cancelled");
  } finally { restore(); }
});

test("E10: run history pages newest first and keeps deleted threads' runs", async () => {
  const { p, id, first, restore } = await offline("history");
  try {
    for (let i = 0; i < 23; i++) {
      const t = await orch.runRoutine(p.id, id, first + i * HOUR);
      t.routineRun!.endedAt = first + i * HOUR + 1;
      t.routineRun!.result = "done";
    }
    const victim = runs(p)[0]!;
    orch.deleteThread(victim.id);
    const r = routine(p, id);
    assert.equal(r.removedRuns?.[0]?.threadId, victim.id);
    const page1 = orch.routineRuns(p.id, id);
    assert.equal(page1.runs.length, 20);
    assert.equal(page1.hasMore, true);
    assert.ok(page1.runs.every((run, i) => i === 0 || run.requestedAt <= page1.runs[i - 1]!.requestedAt));
    const replies: UiEvent[] = [];
    await handleCommand(orch, { type: "loadRoutineRuns", projectId: p.id, routineId: id, before: page1.runs.at(-1)!.requestedAt }, (e) => replies.push(e));
    const page2 = replies[0] as Extract<UiEvent, { type: "routineRuns" }>;
    assert.equal(page2.runs.length, 3);
    assert.equal(page2.hasMore, false);
    assert.ok(page2.runs.some((run) => run.removed && run.threadId === victim.id));
  } finally { restore(); }
});

test("P02: an unknown delivery holds the run for the person; retry is refused after a change; close sends nothing", async () => {
  const p = await orch.createProject({ name: "unknown delivery" });
  const r = orch.routineOp(p.id, { op: "add", routine: { title: "held", task: "/say ran", code: false, everyMinutes: 60, startAt: Date.now() + HOUR } })!;
  const deliverNow = ctx().deliverNow;
  let sends = 0;
  ctx().deliverNow = async (_t: Thread, _runner: unknown, input: any) => {
    sends++;
    input.delivery = { kind: "start", afterTurnId: null, userMessageIds: [] };
    throw new Error("socket hang up");
  };
  try {
    const t = await orch.runRoutine(p.id, r.id, r.nextAt);
    await waitFor(() => t.routineRun!.attention === "delivery");
    assert.equal(t.state, "blocked");
    assert.equal(t.pendingInputs?.length, 1);
    void ctx().drain(t);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sends, 1, "never resent on its own");
    // The held run holds the next slot as blocked.
    assert.equal((await orch.startRoutine(p.id, r.id, { at: routine(p, r.id).nextAt })).result, "blocked");
    orch.routineOp(p.id, { op: "update", id: r.id, revision: routine(p, r.id).revision!, fields: { task: "/say other" } });
    assert.equal(t.routineRun!.endedAt, undefined, "a held delivery is not cancelled behind the person's back");
    const replies: UiEvent[] = [];
    await handleCommand(orch, { type: "resolveRoutineRun", threadId: t.id, action: "retry" }, (e) => replies.push(e));
    assert.equal((replies[0] as any).result, "changed");
    await handleCommand(orch, { type: "resolveRoutineRun", threadId: t.id, action: "close" }, (e) => replies.push(e));
    assert.equal((replies[1] as any).result, "closed");
    assert.equal(t.routineRun!.result, "closed");
    assert.equal(t.pendingInputs, undefined);
    assert.equal(sends, 1);
    // Same revision: retry sends once more, and the run goes on.
    const t2 = await orch.runRoutine(p.id, r.id, routine(p, r.id).nextAt);
    await waitFor(() => t2.routineRun!.attention === "delivery");
    ctx().deliverNow = deliverNow;
    assert.equal(await orch.resolveRoutineRun(t2.id, "retry"), "retried");
    await waitFor(() => t2.routineRun!.endedAt && t2.routineRun);
    assert.equal(t2.routineRun!.result === "idle" || t2.routineRun!.result === "done", true);
    assert.ok(t2.routineRun!.startedAt);
    assert.equal(t2.routineRun!.engine, "codex");
    assert.equal(t2.routineRun!.runnerId, "local");
  } finally { ctx().deliverNow = deliverNow; }
});

test("E05 E10: a scheduled run on a PC records start, end, PC and engine", async () => {
  const p = await orch.createProject({ name: "online run" });
  const r = orch.routineOp(p.id, { op: "add", routine: { title: "online", task: "/say finished", code: false, everyMinutes: 60, startAt: Date.now() + HOUR } })!;
  const t = await orch.runRoutine(p.id, r.id, r.nextAt);
  await waitFor(() => t.routineRun!.endedAt && t.routineRun);
  const run = t.routineRun!;
  assert.ok(run.startedAt && run.endedAt! >= run.startedAt);
  assert.equal(run.runnerId, "local");
  assert.equal(run.engine, "codex");
  assert.equal(run.manual, false);
  assert.ok(["idle", "done"].includes(run.result!));
});

test("E12: create_routine takes a calendar (same checks) and list_routines shows it with its status", async () => {
  const p = await orch.createProject({ name: "tools" });
  const coord = orch.store.thread(p.coordinatorThreadId)!;
  await orch.sendUserMessage(coord.id, `/tool create_routine {"title":"Weekly report","task":"/say report","kind":"research","calendar":{"kind":"weekly","zone":"America/New_York","time":"09:30","days":[1,4]}}`);
  const r = await waitFor(() => orch.store.project(p.id)!.routines?.[0]);
  assert.deepEqual(r.calendar, { kind: "weekly", zone: "America/New_York", time: "09:30", days: [1, 4] });
  assert.equal(r.createdBy, "agent");
  await waitFor(() => !coord.activeTurnId && coord.codexThreadId);
  const call = (tool: string, args: object) => ctx().callTool({ threadId: coord.codexThreadId, turnId: "x", callId: `c-${Math.random()}`, tool, arguments: args });
  const refused = await call("create_routine", { title: "bad", task: "t", kind: "research", calendar: { kind: "monthly", zone: "UTC", time: "09:00", day: 31, months: [2] } });
  assert.equal(refused.success, false);
  assert.match(refused.contentItems[0].text, /dayNotInMonths/);
  const listed = JSON.parse((await call("list_routines", {})).contentItems[0].text.split("\nNow:")[0]);
  assert.deepEqual(listed[0].calendar, r.calendar);
  assert.equal(listed[0].status, "scheduled");
  assert.equal((await call("delete_routine", { routineId: r.id })).success, true);
  assert.equal(orch.store.project(p.id)!.routines, undefined);
});

test("routineOp command answers with a code, and a resent request id changes nothing twice", async () => {
  const p = await orch.createProject({ name: "command" });
  const replies: UiEvent[] = [];
  const op = (requestId: string, o: RoutineOp) => handleCommand(orch, { type: "routineOp", projectId: p.id, requestId, op: o }, (e) => replies.push(e));
  const add: RoutineOp = { op: "add", routine: { title: "c", task: "t", code: false, everyMinutes: 60, startAt: Date.now() + HOUR } };
  await op("r1", add);
  await op("r1", add);
  assert.equal(orch.store.project(p.id)!.routines!.length, 1);
  assert.deepEqual(replies.map((e: any) => [e.type, e.ok]), [["routineOpResult", true], ["routineOpResult", true]]);
  await op("r2", { op: "update", id: (replies[0] as any).routineId, revision: 7, fields: { title: "x" } });
  assert.deepEqual([(replies[2] as any).ok, (replies[2] as any).code], [false, "changed"]);
});

test("1.4.0 data: routineRun true loads as a legacy record that never holds; routines get a revision; routines.json.bak once", async () => {
  const now = Date.now();
  const project: Project = { id: "p_old", name: "old", instructions: "", coordinatorThreadId: "c_old", createdAt: 1,
    routines: [{ id: "r_old", title: "Morning", task: "/say hi", code: false, everyMinutes: 60, nextAt: now + HOUR, lastThreadId: "t_old" }] };
  const thread = (id: string, kind: Thread["kind"], extra: object = {}): Thread => ({ id, projectId: "p_old", kind, title: kind === "worker" ? "Morning" : "old", state: "working", codexThreadId: null, activeTurnId: null, cwd: "", worktree: null, checklist: "", createdAt: 5, updatedAt: 5, ...extra });
  const data = { projects: [project], threads: [thread("c_old", "coordinator", { state: "idle" }), thread("t_old", "worker", { routineRun: true })], messages: [], decisions: [] };
  const dataDir = mkdtempSync(join(tmpdir(), "youhaness-upgrade-"));
  const store = new Store({ load: () => structuredClone(data) as never, save() {} });
  assert.equal(keepRoutinesBackup(store, dataDir), true);
  const saved = JSON.parse(readFileSync(join(dataDir, "routines.json.bak"), "utf8"));
  assert.equal(saved.routines.p_old[0].nextAt, now + HOUR);
  const old = new Orchestrator({ store, memory: () => ({}) as never, timers: false });
  const t = old.store.thread("t_old")!;
  assert.deepEqual(t.routineRun, { routineId: "r_old", legacy: true, revision: 0, scheduledAt: 5, requestedAt: 5, manual: false, skipped: 0 });
  const r = old.store.project("p_old")!.routines![0]! as Routine;
  assert.equal(r.revision, 1);
  assert.equal(r.nextAt, now + HOUR, "the next time is unchanged");
  assert.equal(keepRoutinesBackup(old.store, dataDir), false, "only once");
  assert.ok(existsSync(join(dataDir, "routines.json.bak")));
  assert.equal(old.routineRuns("p_old", "r_old").runs[0]?.legacy, true);
});
