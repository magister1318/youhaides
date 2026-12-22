import { engineOf } from "../../../packages/core/src/engines.ts";
/**
 * What the schedule pages show: routine rows with their status, rule descriptions, run outcomes
 * and times in a routine's own zone. Pure (Intl and the translation catalog only) so it is tested
 * without a browser.
 */
import { ATTENTION_STATUSES, deviceZone, routineStatus } from "../../../packages/core/src/schedule.ts";
import type { Engine, Project, Routine, RoutineRun, RoutineRunView, RoutineStatus, ScheduleCalendar, ScheduleErrorCode, Thread } from "../../../packages/core/src/types.ts";
import { getLocale, t, type MessageKey } from "./i18n/index.ts";

export type Tone = "brand" | "ok" | "run" | "warn" | "danger" | "neutral";

/** Badge colour of each routine status. The same status has the same colour in every language. */
export const STATUS_TONE: Record<RoutineStatus, Tone> = {
  scheduled: "brand",
  overdue: "warn",
  waitingPc: "warn",
  running: "run",
  waiting: "neutral",
  attention: "warn",
  failed: "danger",
  paused: "neutral",
  ended: "neutral",
};

export const statusLabel = (s: RoutineStatus) => t(`schedule.status.${s}` as MessageKey);

/** One routine in the list, with what the list sorts, filters and shows by. */
export interface RoutineRow {
  routine: Routine;
  project: Project;
  engine: Engine;
  status: RoutineStatus;
  lastRun?: RoutineRun;
  /** The thread of the latest run, while it exists. */
  lastThread?: Thread;
}

/** The latest run of a routine: on its last thread, else the newest removed run. */
export function lastRunOf(r: Routine, threads: ReadonlyMap<string, Thread>): { run?: RoutineRun; thread?: Thread } {
  const thread = r.lastThreadId ? threads.get(r.lastThreadId) : undefined;
  const run = thread?.routineRun ?? r.removedRuns?.[0];
  return { run, thread: thread?.routineRun ? thread : undefined };
}

export function routineRows(projects: Project[], threads: Thread[], now: number): RoutineRow[] {
  const byId = new Map(threads.map((x) => [x.id, x]));
  return projects.flatMap((project) => (project.routines ?? []).map((routine) => {
    const { run, thread } = lastRunOf(routine, byId);
    return { routine, project, engine: engineOf(project), status: routineStatus(routine, run, thread, now), lastRun: run, lastThread: thread };
  }));
}

/** Routines the person should look at (the sidebar count). */
export function attentionCount(projects: Project[], threads: Thread[], now: number): number {
  return routineRows(projects, threads, now).filter((row) => ATTENTION_STATUSES.includes(row.status)).length;
}

export type ScheduleTab = "all" | "active" | "paused" | "ended" | "attention";
export const SCHEDULE_TABS: readonly ScheduleTab[] = ["all", "active", "paused", "ended", "attention"];

export function inTab(row: RoutineRow, tab: ScheduleTab): boolean {
  if (tab === "attention") return ATTENTION_STATUSES.includes(row.status);
  if (tab === "paused") return !!row.routine.paused && !row.routine.ended;
  if (tab === "ended") return !!row.routine.ended;
  if (tab === "active") return !row.routine.paused && !row.routine.ended;
  return true;
}

export type ScheduleSort = "next" | "last";

/** Next run: soonest first, routines without a coming run last. Last run: newest first. */
export function sortRows(rows: RoutineRow[], sort: ScheduleSort): RoutineRow[] {
  const coming = (row: RoutineRow) => (row.routine.paused || row.routine.ended ? Infinity : row.routine.nextAt);
  return [...rows].sort((a, b) => sort === "last"
    ? (b.routine.lastRunAt ?? 0) - (a.routine.lastRunAt ?? 0) || a.routine.title.localeCompare(b.routine.title)
    : coming(a) - coming(b) || a.routine.title.localeCompare(b.routine.title));
}

export function matches(row: RoutineRow, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  return [row.routine.title, row.routine.task, row.project.name].some((s) => s.toLocaleLowerCase().includes(q));
}

/** Whether "run now" is offered: never for paused or ended routines. */
export const canRunNow = (r: Routine) => !r.paused && !r.ended;

// ─────────────────────────────── times ───────────────────────────────

/** "Seoul", "New York", "UTC": the place part of an IANA zone. */
export function zoneLabel(zone: string): string {
  const place = zone.split("/").pop() ?? zone;
  return place.replace(/_/g, " ");
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const locale = getLocale();
  const key = `${locale}|${zone}|${JSON.stringify(options)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });
    if (formats.size > 200) formats.clear();
    formats.set(key, f);
  }
  return f;
}

/** An instant as the wall time in `zone`, e.g. "Mon, Dec 21, 9:00 AM". The year shows when it is not this year. */
export function whenIn(at: number, zone: string, now = Date.now()): string {
  const year = format(zone, { year: "numeric" });
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" };
  if (year.format(at) !== year.format(now)) options.year = "numeric";
  return format(zone, options).format(at);
}

/** A compact instant for list badges: the time today, the weekday within a week, else the date. */
export function shortWhen(at: number, zone: string, now = Date.now()): string {
  const day = (ms: number) => Math.floor(Date.parse(`${todayIn(zone, ms)}T00:00Z`) / 86_400_000);
  const days = day(at) - day(now);
  const time: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  if (days === 0) return format(zone, time).format(at);
  if (days > 0 && days < 7) return format(zone, { weekday: "short", ...time }).format(at);
  return format(zone, { month: "numeric", day: "numeric", ...time }).format(at);
}

/** A wall time "HH:mm" in the app's language, e.g. "9:00 AM", "오전 9:00", "9:00". */
export function timeText(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return format("UTC", { hour: "numeric", minute: "2-digit" }).format(Date.UTC(2000, 0, 3, h, m));
}

/** An hour of the day in the app's language, for the hour list. */
export function hourText(hour: number): string {
  return format("UTC", { hour: "numeric" }).format(Date.UTC(2000, 0, 3, hour));
}

/** A calendar date "YYYY-MM-DD" in the app's language, e.g. "Mon, Dec 21, 2026". */
export function dateText(date: string, withWeekday = true): string {
  return format("UTC", { year: "numeric", month: "short", day: "numeric", ...(withWeekday ? { weekday: "short" } : {}) }).format(Date.parse(`${date}T00:00Z`));
}

/** Weekday names, 0 = Sunday, in the app's language. */
export function weekdayNames(style: "short" | "narrow" | "long" = "short"): string[] {
  // 2000-01-02 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => format("UTC", { weekday: style }).format(Date.UTC(2000, 0, 2 + i)));
}

export function monthNames(style: "short" | "long" = "short"): string[] {
  return Array.from({ length: 12 }, (_, i) => format("UTC", { month: style }).format(Date.UTC(2000, i, 1)));
}

export function monthTitle(year: number, month: number): string {
  return format("UTC", { year: "numeric", month: "long" }).format(Date.UTC(year, month - 1, 1));
}

/** First day of the week for a locale, 0 = Sunday … 6 = Saturday. */
export function weekStart(locale: string = getLocale()): number {
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const first = l.getWeekInfo?.().firstDay ?? l.weekInfo?.firstDay;
    if (first) return first % 7;
  } catch { /* an old engine: fall through */ }
  return /^(en|ko|ja)(-|$)/.test(locale) ? 0 : 1;
}

/** Weekdays (0 = Sunday) in the order the locale's week runs. */
export function weekOrder(start = weekStart()): number[] {
  return Array.from({ length: 7 }, (_, i) => (start + i) % 7);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The days of a month as week rows starting on `start`, with null for cells of other months. */
export function monthGrid(year: number, month: number, start: number): Array<Array<string | null>> {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: Array<string | null> = Array.from({ length: (first - start + 7) % 7 }, () => null);
  for (let d = 1; d <= days; d++) cells.push(`${year}-${pad(month)}-${pad(d)}`);
  while (cells.length % 7) cells.push(null);
  const rows: Array<Array<string | null>> = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The same day n months later, kept inside the shorter month. */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${pad(target.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

/** Where a key moves the focused day in a month grid; undefined for keys the grid does not use. */
export function moveDate(date: string, key: string, start: number): string | undefined {
  const weekday = new Date(Date.parse(`${date}T00:00Z`)).getUTCDay();
  const fromStart = (weekday - start + 7) % 7;
  switch (key) {
    case "ArrowLeft": return addDays(date, -1);
    case "ArrowRight": return addDays(date, 1);
    case "ArrowUp": return addDays(date, -7);
    case "ArrowDown": return addDays(date, 7);
    case "Home": return addDays(date, -fromStart);
    case "End": return addDays(date, 6 - fromStart);
    case "PageUp": return addMonths(date, -1);
    case "PageDown": return addMonths(date, 1);
    default: return undefined;
  }
}

/** Today's date in a zone, "YYYY-MM-DD". */
export function todayIn(zone: string, now = Date.now()): string {
  const parts: Record<string, string> = {};
  for (const p of format(zone, { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now)) parts[p.type] = p.value;
  // formatToParts in the app's language still gives numeric parts for 2-digit options.
  return `${parts.year}-${parts.month}-${parts.day}`.replace(/[^\d-]/g, "");
}

/** Every IANA zone this browser knows, with the device's and the given ones first. */
export function zoneList(extra: string[] = []): string[] {
  let all: string[] = [];
  try { all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { /* old engine */ }
  const first = [...new Set([deviceZone(), ...extra, "UTC"])];
  return [...first, ...all.filter((z) => !first.includes(z))];
}

// ─────────────────────────────── rules ───────────────────────────────

/** "Weekdays 9:00 AM", "Every Mon, Wed 9:00 AM", "Monthly on day 15, 6:00 PM" … without the zone. */
export function ruleText(r: Pick<Routine, "calendar" | "everyMinutes">): string {
  const c = r.calendar;
  if (!c) {
    return r.everyMinutes % 60 ? t("schedule.rule.every_minutes", { count: r.everyMinutes }) : t("schedule.rule.every_hours", { count: r.everyMinutes / 60 });
  }
  const time = timeText(c.time);
  let text: string;
  if (c.kind === "once") text = t("schedule.rule.once", { date: dateText(c.date ?? "2000-01-01"), time });
  else if (c.kind === "daily") text = t("schedule.rule.daily", { time });
  else if (c.kind === "weekdays") text = t("schedule.rule.weekdays", { time });
  else if (c.kind === "weekly") {
    const names = weekdayNames();
    const order = weekOrder();
    const days = order.filter((d) => c.days?.includes(d)).map((d) => names[d]).join(t("schedule.list_separator"));
    text = t("schedule.rule.weekly", { days, time });
  } else text = c.day ? t("schedule.rule.monthly_day", { day: c.day, time }) : t("schedule.rule.monthly_last", { time });
  if (c.months?.length) {
    const names = monthNames();
    text += ` · ${c.months.map((m) => names[m - 1]).join(t("schedule.list_separator"))}`;
  }
  if (c.until) text += ` · ${t("schedule.rule.until", { date: dateText(c.until, false) })}`;
  return text;
}

/** The zone a routine's times are shown in: its calendar's, else this device's. */
export const routineZone = (r: Pick<Routine, "calendar">) => r.calendar?.zone ?? deviceZone();

export const errorText = (code: ScheduleErrorCode | undefined) => t(`schedule.error.${code ?? "invalid"}` as MessageKey);

// ─────────────────────────────── runs ───────────────────────────────

export type RunState = "done" | "review" | "idle" | "failed" | "cancelled" | "closed" | "running" | "waitingPc" | "attention" | "removed" | "legacy";

export const RUN_TONE: Record<RunState, Tone> = {
  done: "ok",
  review: "brand",
  idle: "neutral",
  failed: "danger",
  cancelled: "neutral",
  closed: "neutral",
  running: "run",
  waitingPc: "warn",
  attention: "warn",
  removed: "neutral",
  legacy: "neutral",
};

/** What a run in the history shows. `threadState` is its thread's state while the thread exists. */
export function runState(run: RoutineRunView, threadState?: Thread["state"]): RunState {
  if (run.legacy) return "legacy";
  if (run.attention && !run.endedAt) return "attention";
  if (run.endedAt) return run.result ?? (run.failure ? "failed" : "idle");
  if (run.removed) return "removed";
  if (!run.startedAt) return threadState === "blocked" ? "attention" : "waitingPc";
  return threadState === "blocked" ? "attention" : "running";
}

export const runLabel = (s: RunState) => t(`schedule.run.${s}` as MessageKey);

/** "4 min", "1 h 5 min": how long a run took. */
export function durationText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return t("schedule.minutes", { count: minutes });
  return t("schedule.hours_minutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

// ─────────────────────────────── links ───────────────────────────────

/** `#schedule=<routineId>&project=<projectId>`: opens that routine's detail. */
export function scheduleHash(projectId: string, routineId: string): string {
  return `#schedule=${encodeURIComponent(routineId)}&project=${encodeURIComponent(projectId)}`;
}

export function parseScheduleHash(hash: string): { projectId?: string; routineId?: string } | undefined {
  if (!/^#schedule(=|&|$)/.test(hash)) return undefined;
  const q = new URLSearchParams(hash.slice(1));
  const routineId = q.get("schedule") || undefined;
  const projectId = q.get("project") || undefined;
  return { routineId, projectId };
}

/** A calendar rule with every field its kind does not use removed (as the editor keeps them all). */
export function calendarFor(draft: ScheduleCalendar): ScheduleCalendar {
  const c: ScheduleCalendar = { kind: draft.kind, zone: draft.zone, time: draft.time };
  if (draft.kind === "once") {
    c.date = draft.date;
    if (draft.instance === "later") c.instance = "later";
    return c;
  }
  if (draft.kind === "weekly") c.days = draft.days;
  if (draft.kind === "monthly") c.day = draft.day;
  if (draft.months?.length && draft.months.length < 12) c.months = draft.months;
  if (draft.until) c.until = draft.until;
  return c;
}
