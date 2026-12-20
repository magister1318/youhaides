import { getLocale, t as translate } from "../i18n.ts";
import {
  advance, CHANGES_KEPT, cleanCalendar, deviceZone, dueSlots, legacyRun, nextRun, REMOVED_RUNS_KEPT, ROUTINE_MAX_MINUTES, ROUTINE_MIN_MINUTES,
  ROUTINE_TASK_MAX, ROUTINE_TITLE_MAX, ScheduleError, SKIPS_KEPT,
} from "../schedule.ts";
import type { Store } from "../store.ts";
import type {
  Engine, Project, Routine, RoutineActor, RoutineChange, RoutineDraft, RoutineOp, RoutineRun, RoutineRunView, RoutineSkipReason,
  RoutineStartResult, Thread,
} from "../types.ts";
import type { OrchestratorContext } from "./context.ts";
import { errMsg, id } from "./shared.ts";

/**
 * Routines: per-routine changes with revisions, slot reservation, overlap guard, missed-slot
 * catch-up, "run now" deduplication and run records. See docs/SCHEDULES.md.
 */

type Context = Pick<OrchestratorContext,
  | "acceptInput"
  | "addMessage"
  | "drain"
  | "emitUi"
  | "mustThread"
  | "setState"
  | "spawnWorker"
  | "store"
  | "touchThread"
>;

const MINUTE = 60_000;
/** "Run now" within this long of the last run or the next slot answers recent / due. */
const RUN_NOW_WINDOW = MINUTE;

// ─────────────────────────────── definitions ───────────────────────────────

const sameTiming = (a: Pick<Routine, "calendar" | "everyMinutes">, b: Pick<Routine, "calendar" | "everyMinutes">) =>
  JSON.stringify(a.calendar ?? null) === JSON.stringify(b.calendar ?? null) && (a.calendar ? true : a.everyMinutes === b.everyMinutes);

/** The first slot at or after `start` on an interval grid that is after now. */
function onGrid(start: number, everyMinutes: number, now: number): number {
  if (start > now) return start;
  const step = everyMinutes * MINUTE;
  return start + (Math.floor((now - start) / step) + 1) * step;
}

/**
 * A routine as a draft describes it, checked. Timing is recomputed only when it changed (or a
 * new start was given), so a page's stale idea of nextAt never moves the schedule.
 */
export function buildRoutine(draft: Partial<RoutineDraft>, current: Routine | undefined, now: number): Routine {
  const title = String(draft.title ?? "").trim();
  const task = String(draft.task ?? "").trim();
  if (!title) throw new ScheduleError("titleEmpty");
  if (title.length > ROUTINE_TITLE_MAX) throw new ScheduleError("titleTooLong", `${title.length} > ${ROUTINE_TITLE_MAX}`);
  if (!task) throw new ScheduleError("taskEmpty");
  if (task.length > ROUTINE_TASK_MAX) throw new ScheduleError("taskTooLong", `${task.length} > ${ROUTINE_TASK_MAX}`);
  const calendar = draft.calendar ? cleanCalendar({ ...draft.calendar, zone: draft.calendar.zone || deviceZone() }) : undefined;
  const everyMinutes = calendar ? 1440 : Number(draft.everyMinutes);
  if (!calendar && (!Number.isInteger(everyMinutes) || everyMinutes < ROUTINE_MIN_MINUTES || everyMinutes > ROUTINE_MAX_MINUTES)) throw new ScheduleError("interval", String(draft.everyMinutes));
  const base: Routine = {
    ...(current ?? { id: "" }),
    title, task, code: !!draft.code, everyMinutes,
    nextAt: current?.nextAt ?? 0,
  };
  if (calendar) base.calendar = calendar;
  else delete base.calendar;
  const keep = current && draft.startAt === undefined && sameTiming(current, base);
  if (!keep) {
    if (calendar) {
      const next = nextRun(calendar, now);
      if (next === undefined) throw new ScheduleError("noFuture");
      base.nextAt = next;
    } else {
      const start = Number(draft.startAt ?? now + everyMinutes * MINUTE);
      if (!Number.isFinite(start) || !Number.isFinite(new Date(start).getTime())) throw new ScheduleError("startAt", String(draft.startAt));
      base.nextAt = onGrid(Math.round(start), everyMinutes, now);
    }
    delete base.ended;
  }
  return base;
}

const changeOf = (by: RoutineActor, kind: RoutineChange["kind"], at: number, r: Routine): RoutineChange[] =>
  [{ at, by, kind }, ...(r.changes ?? [])].slice(0, CHANGES_KEPT);

function publish(ctx: Pick<Context, "store" | "emitUi">, project: Project): void {
  ctx.store.touch();
  ctx.store.flush();
  ctx.emitUi({ type: "project", project });
}

/** Applies one routine change. Returns the routine (undefined after delete). Throws ScheduleError. */
export function routineOp(ctx: Context, projectId: string, op: RoutineOp, by: RoutineActor, now = Date.now()): Routine | undefined {
  const project = ctx.store.project(projectId);
  if (!project || !op || typeof op !== "object") throw new ScheduleError(project ? "invalid" : "notFound");
  const list = [...(project.routines ?? [])];
  if (op.op === "add") {
    const draft = op.routine ?? ({} as RoutineDraft);
    const r = buildRoutine(draft, undefined, now);
    const twin = list.find((x) => !x.ended && x.title === r.title && x.task === r.task && sameTiming(x, r));
    if (twin) throw new ScheduleError("duplicate", twin.id);
    Object.assign(r, { id: id("rtn"), revision: 1, createdAt: now, createdBy: by, changes: changeOf(by, "add", now, r) });
    if (draft.paused) r.paused = true;
    project.routines = [...list, r];
    publish(ctx, project);
    return r;
  }
  const at = list.findIndex((x) => x.id === op.id);
  if (at < 0) throw new ScheduleError("notFound", String(op.id));
  const cur = list[at]!;
  if (op.revision !== undefined && op.revision !== (cur.revision ?? 0)) throw new ScheduleError("changed");
  if (op.op === "delete") {
    list.splice(at, 1);
    project.routines = list.length ? list : undefined;
    reconcileRuns(ctx, project, cur, "delete", now);
    publish(ctx, project);
    return undefined;
  }
  let next: Routine;
  if (op.op === "update") {
    const f = op.fields ?? {};
    const draft: Partial<RoutineDraft> = {
      title: f.title ?? cur.title, task: f.task ?? cur.task, code: f.code ?? cur.code,
      calendar: f.calendar === undefined ? cur.calendar : f.calendar,
      everyMinutes: f.everyMinutes ?? cur.everyMinutes,
      ...(f.startAt !== undefined ? { startAt: f.startAt } : {}),
    };
    next = buildRoutine(draft, cur, now);
    if (list.some((x) => x.id !== cur.id && !x.ended && x.title === next.title && x.task === next.task && sameTiming(x, next))) throw new ScheduleError("duplicate");
    if (next.ended) throw new ScheduleError("ended");
  } else {
    if (cur.ended) throw new ScheduleError("ended");
    if (!!cur.paused === (op.op === "pause")) return cur;
    next = { ...cur };
    if (op.op === "pause") next.paused = true;
    else {
      delete next.paused;
      const nextAt = advance(cur, now);
      if (nextAt === undefined) throw new ScheduleError("noFuture");
      next.nextAt = nextAt;
    }
  }
  next.revision = (cur.revision ?? 0) + 1;
  next.changes = changeOf(by, op.op, now, cur);
  list[at] = next;
  project.routines = list;
  reconcileRuns(ctx, project, next, op.op, now);
  publish(ctx, project);
  return next;
}

/**
 * A page from before 1.5.0 sends the whole list. It may add routines and pause or resume ones
 * it knows; it never deletes (it cannot know about routines made since it opened) and never
 * moves a schedule (its nextAt may be stale).
 */
export function legacyRoutineOps(project: Project, incoming: Array<Partial<Routine>>): RoutineOp[] {
  const ops: RoutineOp[] = [];
  const current = new Map((project.routines ?? []).map((r) => [r.id, r]));
  for (const r of Array.isArray(incoming) ? incoming : []) {
    const cur = r.id ? current.get(r.id) : undefined;
    if (!cur) {
      ops.push({ op: "add", routine: { title: String(r.title ?? ""), task: String(r.task ?? ""), code: !!r.code, ...(r.calendar ? { calendar: r.calendar } : { everyMinutes: Number(r.everyMinutes), startAt: Number(r.nextAt) }), ...(r.paused ? { paused: true } : {}) } });
      continue;
    }
    // A page that knows revisions must have seen the current one; older pages never saw any.
    if (r.revision !== undefined && r.revision !== (cur.revision ?? 0)) continue;
    if (!cur.ended && !!r.paused !== !!cur.paused) ops.push({ op: r.paused ? "pause" : "resume", id: cur.id });
  }
  return ops;
}

/**
 * After a change, scheduled runs of the routine that have not been handed to a PC yet are
 * cancelled; "run now" runs survive a pause or resume.
 */
function reconcileRuns(ctx: Context, project: Project, r: Routine, kind: "update" | "pause" | "resume" | "delete", now: number): void {
  for (const t of ctx.store.threadsOf(project.id)) {
    const run = t.routineRun;
    const head = t.pendingInputs?.[0];
    if (!run || run.legacy || run.routineId !== r.id || run.startedAt || run.endedAt || run.attention || t.activeTurnId || !head || head.delivery) continue;
    if (run.manual && (kind === "pause" || kind === "resume")) {
      run.revision = r.revision ?? run.revision;
      ctx.touchThread(t);
      continue;
    }
    t.pendingInputs!.shift();
    if (!t.pendingInputs!.length) delete t.pendingInputs;
    delete t.pendingInput;
    run.endedAt = now;
    run.result = "cancelled";
    if (!t.pendingInputs?.length) t.state = "idle";
    ctx.addMessage(t.id, "system", translate("schedule.run_cancelled_by_change"));
    ctx.touchThread(t);
  }
}

// ─────────────────────────────── runs ───────────────────────────────

/**
 * Why the routine's previous run still holds back a new one, or undefined. Only an open run of
 * this routine holds: a legacy record, or a finished run the person keeps talking in, never does.
 */
export function holdOf(t: Thread | undefined, routineId: string): RoutineSkipReason | undefined {
  const run = t?.routineRun;
  if (!t || !run || run.legacy || run.routineId !== routineId || run.endedAt) return undefined;
  if (run.attention) return "blocked";
  if (!run.startedAt) return t.state === "blocked" ? "blocked" : "pending";
  if (t.activeTurnId || t.state === "working") return "running";
  if (t.state === "blocked") return "blocked";
  if (t.wake) return "wake";
  if (t.pendingInputs?.length) return "running";
  return undefined;
}

/** A minute in the person's language, in `zone`, for messages. */
function slotText(at: number, zone: string): string {
  const tag = getLocale() === "ko" ? "ko-KR" : getLocale() === "ja" ? "ja-JP" : "en-US";
  return new Intl.DateTimeFormat(tag, { timeZone: zone, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(at);
}

export type RoutineOutcome = { result: RoutineStartResult; thread?: Thread };

/**
 * Starts a run, or says why not. A due slot (`at` given) moves the routine on before the thread
 * is made, so a timer that fires twice starts one thread; a person's "run now" (no `at`) never
 * moves the schedule, except that it uses up a once-rule.
 */
export async function startRoutine(ctx: Context, projectId: string, routineId: string, opts: { at?: number; requestId?: string; revision?: number } = {}): Promise<RoutineOutcome> {
  const manual = opts.at === undefined;
  const now = opts.at ?? Date.now();
  const project = ctx.store.project(projectId);
  const r = project?.routines?.find((x) => x.id === routineId);
  if (!project || !r) return { result: "notFound" };
  const previous = r.lastThreadId ? ctx.store.thread(r.lastThreadId) : undefined;
  const requestId = typeof opts.requestId === "string" && opts.requestId ? opts.requestId.slice(0, 120) : undefined;
  if (manual && requestId) {
    // The same request again (a double click, a reconnect) gets its first answer.
    const same = ctx.store.threadsOf(projectId).find((t) => t.routineRun?.routineId === routineId && t.routineRun.requestId === requestId);
    if (same) return { result: "started", thread: same };
    const removed = r.removedRuns?.find((run) => run.requestId === requestId);
    if (removed) return { result: removed.failure === "spawn" ? "failed" : "started" };
  }
  if (opts.revision !== undefined && opts.revision !== (r.revision ?? 0)) return { result: "changed" };
  if (r.ended) return { result: "ended" };
  if (manual && r.paused) return { result: "paused" };
  if (!manual && (r.paused || r.nextAt > now)) return { result: "changed", thread: previous };
  if (manual && r.lastRunAt !== undefined && now - r.lastRunAt <= RUN_NOW_WINDOW) return { result: "recent", thread: previous };
  if (manual && r.nextAt <= now + RUN_NOW_WINDOW) return { result: "due" };
  const hold = holdOf(previous, r.id);
  if (manual && hold) return { result: hold, thread: previous };
  const scheduled = manual ? now : r.nextAt;
  const { slots, total } = manual ? { slots: [] as number[], total: 0 } : dueSlots(r, scheduled, now);
  // Reserve the slot first.
  if (!manual) {
    const next = advance(r, now);
    if (next === undefined) r.ended = true;
    else r.nextAt = next;
  } else if (r.calendar?.kind === "once") r.ended = true;
  if (hold && previous?.routineRun) {
    const run = previous.routineRun;
    run.skipped = (run.skipped ?? 0) + total;
    run.skips = [...slots.map((s) => ({ at: s, reason: hold })).reverse(), ...(run.skips ?? [])].slice(0, SKIPS_KEPT);
    // A run waiting on the person stops the schedule until they act: say so once per run.
    if ((hold === "blocked" || hold === "wake") && !run.notified) {
      run.notified = now;
      const zone = r.calendar?.zone ?? deviceZone();
      ctx.addMessage(project.coordinatorThreadId, "system", translate("schedule.slots_skipped", {
        title: r.title, reason: translate(hold === "blocked" ? "schedule.skip_blocked" : "schedule.skip_wake"),
        times: slots.slice(-3).map((s) => slotText(s, zone)).join(", "),
      }));
      ctx.addMessage(project.coordinatorThreadId, "system", previous.title, { threadRef: previous.id });
    }
    ctx.touchThread(previous);
    publish(ctx, project);
    return { result: hold, thread: previous };
  }
  r.lastRunAt = now;
  const missed = slots.slice(0, -1);
  const run: RoutineRun = {
    routineId: r.id, revision: r.revision ?? 0, scheduledAt: scheduled, requestedAt: now, manual,
    ...(requestId ? { requestId } : {}),
    skipped: Math.max(0, total - 1),
    // Slots that passed while no PC ran Youhaness; nothing held them back but the outage.
    ...(missed.length ? { skips: missed.map((s) => ({ at: s, reason: "pending" as const })).reverse().slice(0, SKIPS_KEPT) } : {}),
  };
  const coord = ctx.mustThread(project.coordinatorThreadId);
  const pending = ctx.spawnWorker(project, r.title, translate("recovery.the_routine_started_this_thread_on_schedule", { task: r.task, title: r.title }), coord, { from: "coordinator", code: r.code, routineRun: run });
  publish(ctx, project);
  try {
    return { result: "started", thread: await pending };
  } catch (err) {
    // The slot is spent; the run is kept as a failure rather than lost.
    const failed: RoutineRun = { ...run, endedAt: Date.now(), result: "failed", failure: "spawn" };
    r.removedRuns = [failed, ...(r.removedRuns ?? [])].slice(0, REMOVED_RUNS_KEPT);
    ctx.addMessage(project.coordinatorThreadId, "system", translate("recovery.could_not_start_routine", { title: r.title, value: errMsg(err) }));
    publish(ctx, project);
    return { result: "failed" };
  }
}

/** A run's start and end, from its thread (called on every thread change). */
export function stampRun(thread: Thread, where: { runnerId: string; engine: Engine; model?: string | null }, now = thread.updatedAt): void {
  const run = thread.routineRun;
  if (!run || run.legacy || run.endedAt) return;
  if (thread.activeTurnId && !run.startedAt) {
    run.startedAt = now;
    run.runnerId = where.runnerId;
    run.engine = where.engine;
    if (where.model) run.model = where.model;
    delete run.attention;
  }
  if (!thread.activeTurnId && !thread.pendingInputs?.length && !thread.wake && !run.attention && ["done", "review", "failed", "idle"].includes(thread.state)) {
    run.endedAt = now;
    run.result = thread.state as RoutineRun["result"];
    if (thread.state === "failed" && !run.failure) run.failure = run.startedAt ? "turn" : "delivery";
  }
}

/** The first message of a run that has not started: its delivery decides whether the run happens. */
export const firstRoutineInput = (thread: Thread) => {
  const run = thread.routineRun;
  return !!run && !run.legacy && !run.startedAt && !run.endedAt;
};

/** The delivery of a run's first message has an unknown outcome: hold it for the person, never resend on our own. */
export function holdDelivery(ctx: Pick<Context, "setState" | "addMessage" | "store">, thread: Thread): void {
  thread.routineRun!.attention = "delivery";
  ctx.addMessage(thread.id, "system", translate("schedule.delivery_unknown"));
  ctx.setState(thread, "blocked");
  ctx.store.flush();
}

/** The person answered a held delivery: send it again (if the routine did not change) or close the run. */
export async function resolveRoutineRun(ctx: Context, threadId: string, action: "retry" | "close"): Promise<"retried" | "closed" | "changed" | "none"> {
  const t = ctx.mustThread(threadId);
  const run = t.routineRun;
  const input = t.pendingInputs?.[0];
  if (!run || run.attention !== "delivery" || !input || t.activeTurnId) return "none";
  if (action === "retry") {
    const r = ctx.store.project(t.projectId)?.routines?.find((x) => x.id === run.routineId);
    if (!r || (r.revision ?? 0) !== run.revision) return "changed";
    delete input.delivery;
    delete run.attention;
    ctx.addMessage(t.id, "system", translate("schedule.delivery_retried"));
    ctx.setState(t, "working");
    ctx.store.flush();
    void ctx.drain(t);
    return "retried";
  }
  delete run.attention;
  delete t.pendingInput;
  ctx.acceptInput(t, input);
  run.endedAt = Date.now();
  run.result = "closed";
  ctx.addMessage(t.id, "system", translate("schedule.delivery_closed"));
  ctx.setState(t, "idle");
  ctx.store.flush();
  return "closed";
}

/** A deleted thread leaves a summary of its run on the routine. */
export function keepRemovedRun(ctx: Pick<Context, "store" | "emitUi">, t: Thread, now = Date.now()): void {
  const run = t.routineRun;
  if (!run || run.legacy) return;
  const project = ctx.store.project(t.projectId);
  const r = project?.routines?.find((x) => x.id === run.routineId);
  if (!project || !r) return;
  const { attention: _attention, ...kept } = run;
  r.removedRuns = [{ ...kept, endedAt: run.endedAt ?? now, result: run.result ?? "cancelled", threadId: t.id, title: t.title, removedAt: now }, ...(r.removedRuns ?? [])].slice(0, REMOVED_RUNS_KEPT);
  publish(ctx, project);
}

/** A page of a routine's runs, newest first: threads' runs and removed ones. */
export function routineRuns(store: Store, projectId: string, routineId: string, before?: number, limit = 20): { runs: RoutineRunView[]; hasMore: boolean } {
  const r = store.project(projectId)?.routines?.find((x) => x.id === routineId);
  const all: RoutineRunView[] = [
    ...store.threadsOf(projectId).flatMap((t) => (t.routineRun?.routineId === routineId ? [{ ...t.routineRun, threadId: t.id, title: t.title }] : [])),
    ...(r?.removedRuns ?? []).map((run) => (run.removedAt ? { ...run, removed: true } : { ...run })),
  ].filter((run) => before === undefined || run.requestedAt < before).sort((a, b) => b.requestedAt - a.requestedAt);
  const size = Math.max(1, Math.min(100, Math.trunc(limit) || 20));
  return { runs: all.slice(0, size), hasMore: all.length > size };
}

/**
 * Data from 1.4.0: routines get a revision; `routineRun: true` threads become legacy records,
 * matched to their routine by lastThreadId or by title.
 */
export function normalizeSchedules(store: Store): void {
  let changed = false;
  for (const p of store.projects) for (const r of p.routines ?? []) {
    if (r.revision === undefined) { r.revision = 1; changed = true; }
  }
  for (const t of store.threads) {
    if ((t.routineRun as unknown) !== true) continue;
    const routines = store.project(t.projectId)?.routines ?? [];
    const named = routines.filter((r) => r.title === t.title);
    const owner = routines.find((r) => r.lastThreadId === t.id) ?? (named.length === 1 ? named[0] : undefined);
    t.routineRun = legacyRun(owner?.id ?? "", t.createdAt);
    changed = true;
  }
  if (changed) store.touch();
}
