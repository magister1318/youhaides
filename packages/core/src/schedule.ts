/**
 * Calendar rules for routines: when the next run is, in the routine's own time zone.
 *
 * Pure (Intl only, no Node APIs) so the web app can import it for previews and validation.
 * Wall times are "YYYY-MM-DDTHH:mm" strings in a zone; instants are epoch milliseconds.
 */
import type { Routine, RoutineRun, RoutineStatus, ScheduleCalendar, ScheduleErrorCode, ScheduleKind } from "./types.ts";

const DAY = 86_400_000;
const MINUTE = 60_000;
/** Interval routines: shortest and longest gap between runs. */
export const ROUTINE_MIN_MINUTES = 15;
export const ROUTINE_MAX_MINUTES = 366 * 24 * 60;
export const ROUTINE_TITLE_MAX = 80;
export const ROUTINE_TASK_MAX = 4000;
/** Kept per run: skipped slots (newest first). The count keeps going. */
export const SKIPS_KEPT = 50;
/** Kept per routine: runs whose thread was deleted, or that never got one. */
export const REMOVED_RUNS_KEPT = 100;
/** Kept per routine: its latest definition changes. */
export const CHANGES_KEPT = 5;
/** Missed calendar slots counted at most, so a long outage never loops for long. */
export const MISSED_COUNTED = 100;
/** A run waiting for a PC this long needs the person's attention. */
export const PC_WAIT_ATTENTION_MS = 15 * MINUTE;

export const SCHEDULE_KINDS: readonly ScheduleKind[] = ["once", "daily", "weekdays", "weekly", "monthly"];

/** A refused schedule or routine change. `code` is for pages to translate; the message is for logs and agents. */
export class ScheduleError extends Error {
  constructor(readonly code: ScheduleErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ScheduleError";
  }
}

/** This device's IANA zone (on the core: the PC's zone). */
export function deviceZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

const formats = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formats.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    if (formats.size > 64) formats.clear();
    formats.set(zone, f);
  }
  return f;
}

/** Whether `zone` is an IANA zone this runtime knows. */
export function validZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try { formatter(zone); return true; } catch { return false; }
}

/** The wall minute ("YYYY-MM-DDTHH:mm") of an instant in a zone. */
export function wallMinute(at: number, zone: string): string {
  const parts: Record<string, string> = {};
  for (const p of formatter(zone).formatToParts(at)) parts[p.type] = p.value;
  const year = parts.year!.padStart(4, "0");
  return `${year}-${parts.month}-${parts.day}T${parts.hour === "24" ? "00" : parts.hour}:${parts.minute}`;
}

/**
 * Every instant whose wall minute in `zone` is `wall`: none in a daylight saving gap, two in an
 * overlap (earlier first), otherwise one.
 */
export function instants(wall: string, zone: string): number[] {
  const nominal = Date.parse(`${wall}:00Z`);
  if (!Number.isFinite(nominal)) return [];
  const found = new Set<number>();
  // The zone's offsets a day around the wall time cover both sides of any transition.
  for (const probe of [nominal - DAY, nominal - DAY / 4, nominal, nominal + DAY / 4, nominal + DAY]) {
    const offset = Date.parse(`${wallMinute(probe, zone)}:00Z`) - Math.floor(probe / MINUTE) * MINUTE;
    const at = nominal - offset;
    if (wallMinute(at, zone) === wall) found.add(at);
  }
  return [...found].sort((a, b) => a - b);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A real calendar date in YYYY-MM-DD form. */
export function isDate(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** The most days each month can have (February in a leap year). */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const intList = (xs: unknown, lo: number, hi: number) =>
  Array.isArray(xs) && xs.length > 0 && xs.length <= hi - lo + 1 && new Set(xs).size === xs.length && xs.every((x) => Number.isInteger(x) && x >= lo && x <= hi);

/** Throws a ScheduleError when the rule can never be valid. Does not look at the clock. */
export function validateCalendar(c: ScheduleCalendar): void {
  if (!c || typeof c !== "object" || !SCHEDULE_KINDS.includes(c.kind)) throw new ScheduleError("kind");
  if (!validZone(c.zone)) throw new ScheduleError("zone", String(c.zone));
  if (typeof c.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(c.time)) throw new ScheduleError("time", String(c.time));
  if (c.kind === "once") {
    if (!isDate(c.date)) throw new ScheduleError("date", String(c.date));
    if (c.instance !== undefined && c.instance !== "earlier" && c.instance !== "later") throw new ScheduleError("instance");
  } else if (c.date !== undefined || c.instance !== undefined) throw new ScheduleError(c.date !== undefined ? "date" : "instance");
  if (c.kind === "weekly" ? !intList(c.days, 0, 6) : c.days !== undefined) throw new ScheduleError("days");
  if (c.kind === "monthly" ? !(Number.isInteger(c.day) && c.day! >= 0 && c.day! <= 31) : c.day !== undefined) throw new ScheduleError("day");
  if (c.months !== undefined && (c.kind === "once" || !intList(c.months, 1, 12))) throw new ScheduleError("months");
  if (c.until !== undefined && (c.kind === "once" || !isDate(c.until))) throw new ScheduleError("until", String(c.until));
  // A day none of the chosen months has never comes, e.g. the 31st in February only.
  if (c.kind === "monthly" && c.day && c.months && c.months.every((m) => MONTH_DAYS[m - 1]! < c.day!)) throw new ScheduleError("dayNotInMonths");
}

/** Only the fields a rule of its kind uses, in a fixed order (stored and compared as is). */
export function cleanCalendar(input: unknown): ScheduleCalendar {
  const c = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const kind = c.kind as ScheduleKind;
  const sorted = (xs: unknown) => (Array.isArray(xs) ? [...xs].map(Number).sort((a, b) => a - b) : xs) as number[] | undefined;
  const out: ScheduleCalendar = { kind, zone: c.zone as string, time: c.time as string };
  if (c.date !== undefined) out.date = c.date as string;
  if (c.instance !== undefined) out.instance = c.instance as "earlier" | "later";
  if (c.days !== undefined) out.days = sorted(c.days);
  if (c.day !== undefined) out.day = c.day as number;
  if (c.months !== undefined) out.months = sorted(c.months);
  if (c.until !== undefined && c.until !== null && c.until !== "") out.until = c.until as string;
  validateCalendar(out);
  return out;
}

/** The first instant at or after a wall time on its day; skipped minutes move to the next valid one. */
function onDay(date: string, time: string, zone: string, later = false): number | undefined {
  const exact = instants(`${date}T${time}`, zone);
  if (exact.length) return later ? exact.at(-1) : exact[0];
  const [h, m] = time.split(":").map(Number) as [number, number];
  for (let minute = h * 60 + m + 1; minute < 24 * 60; minute++) {
    const at = instants(`${date}T${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`, zone)[0];
    if (at !== undefined) return at;
  }
  return undefined;
}

/** The first run of the rule strictly after `after`, or undefined when there is none. */
export function nextRun(c: ScheduleCalendar, after: number): number | undefined {
  validateCalendar(c);
  if (c.kind === "once") {
    const at = onDay(c.date!, c.time, c.zone, c.instance === "later");
    return at !== undefined && at > after ? at : undefined;
  }
  const start = Date.parse(`${wallMinute(after, c.zone).slice(0, 10)}T00:00Z`);
  // Two years find every rule but "February 29th only", which may need eight.
  const leapOnly = c.kind === "monthly" && c.day === 29 && c.months?.length === 1 && c.months[0] === 2;
  const days = leapOnly ? 8 * 366 : 2 * 366;
  for (let i = 0; i <= days; i++) {
    const d = new Date(start + i * DAY);
    const date = d.toISOString().slice(0, 10);
    if (c.until && date > c.until) return undefined;
    if (c.months && !c.months.includes(d.getUTCMonth() + 1)) continue;
    const weekday = d.getUTCDay();
    if (c.kind === "weekdays" && (weekday === 0 || weekday === 6)) continue;
    if (c.kind === "weekly" && !c.days!.includes(weekday)) continue;
    if (c.kind === "monthly" && (c.day ? d.getUTCDate() !== c.day : new Date(+d + DAY).getUTCDate() !== 1)) continue;
    // An overlap runs once, at its earlier instance: a later instance on the same day is not a new slot.
    const at = onDay(date, c.time, c.zone);
    if (at !== undefined && at > after) return at;
  }
  return undefined;
}

/** What advances a routine: its calendar, or its interval from nextAt. */
type Timing = Pick<Routine, "calendar" | "everyMinutes" | "nextAt">;

/** The routine's first slot strictly after `now` (never a missed one), or undefined when it has ended. */
export function advance(r: Timing, now: number): number | undefined {
  if (r.nextAt > now) return r.nextAt;
  if (r.calendar) return nextRun(r.calendar, now);
  const step = r.everyMinutes * MINUTE;
  return r.nextAt + (Math.floor((now - r.nextAt) / step) + 1) * step;
}

/** Up to `count` coming runs starting with nextAt, for previews. */
export function preview(r: Timing, count = 3): number[] {
  const times: number[] = [];
  let at: number | undefined = r.nextAt;
  while (at !== undefined && Number.isFinite(at) && times.length < count) {
    times.push(at);
    at = r.calendar ? nextRun(r.calendar, at) : at + r.everyMinutes * MINUTE;
  }
  return times;
}

/** Slots from `scheduled` up to `now`, oldest first, and how many there were in all. */
export function dueSlots(r: Timing, scheduled: number, now: number): { slots: number[]; total: number } {
  const slots = [scheduled];
  if (r.calendar) {
    let next = nextRun(r.calendar, scheduled);
    while (next !== undefined && next <= now && slots.length < MISSED_COUNTED) {
      slots.push(next);
      next = nextRun(r.calendar, next);
    }
    return { slots, total: slots.length };
  }
  const step = r.everyMinutes * MINUTE;
  const total = Math.floor((now - scheduled) / step) + 1;
  // A long outage only needs its count; keep the latest slots' times.
  for (let i = Math.max(1, total - SKIPS_KEPT); i < total; i++) slots.push(scheduled + i * step);
  return { slots, total };
}

/** Whether the zone's offset differs between two instants (a preview crosses a DST change). */
export function offsetChanges(times: number[], zone: string): boolean {
  const offset = (at: number) => Date.parse(`${wallMinute(at, zone)}:00Z`) - Math.floor(at / MINUTE) * MINUTE;
  return times.some((t, i) => i > 0 && offset(t) !== offset(times[i - 1]!));
}

/** A run that was recorded as `routineRun: true` (1.4.0 and earlier): shown as an earlier run, never holds. */
export function legacyRun(routineId: string, at: number): RoutineRun {
  return { routineId, legacy: true, revision: 0, scheduledAt: at, requestedAt: at, manual: false, skipped: 0 };
}

/**
 * What the routine is doing, for lists and the sidebar count. `lastRun` is the run on the routine's
 * lastThreadId thread (or the newest removed run).
 */
export function routineStatus(r: Routine, lastRun: RoutineRun | undefined, thread: { state: string; activeTurnId: string | null; wake?: unknown } | undefined, now: number): RoutineStatus {
  const open = lastRun && !lastRun.legacy && lastRun.routineId === r.id && !lastRun.endedAt;
  if (open && lastRun.attention) return "attention";
  if (open && !lastRun.startedAt) return thread?.state === "blocked" ? "attention" : now - lastRun.requestedAt >= PC_WAIT_ATTENTION_MS ? "attention" : "waitingPc";
  if (open && thread?.state === "blocked") return "attention";
  if (open && thread?.wake && !thread.activeTurnId && thread.state !== "working") return "waiting";
  if (open) return "running";
  if (lastRun && !lastRun.legacy && lastRun.routineId === r.id && lastRun.result === "failed") return "failed";
  if (r.ended) return "ended";
  if (r.paused) return "paused";
  if (r.nextAt <= now) return "overdue";
  return "scheduled";
}

/** Statuses the person should look at (sidebar count). */
export const ATTENTION_STATUSES: readonly RoutineStatus[] = ["attention", "failed"];
