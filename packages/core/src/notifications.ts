import type { Thread } from "./types.ts";

export interface NotificationPreferences {
  zone: string;
  quiet: { enabled: boolean; start: string; end: string; approvals: boolean };
  digest: { enabled: boolean; time: string };
}
export const defaultNotifications = (): NotificationPreferences => ({ zone: "UTC", quiet: { enabled: false, start: "22:00", end: "08:00", approvals: false }, digest: { enabled: false, time: "18:00" } });
const validTime = (v: unknown): v is string => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
export function notificationPreferences(value: unknown): NotificationPreferences {
  const v = value as NotificationPreferences;
  if (!v || !validTime(v.quiet?.start) || !validTime(v.quiet?.end) || !validTime(v.digest?.time)) throw new Error("알림 시간을 확인해 주세요.");
  try { new Intl.DateTimeFormat("en", { timeZone: v.zone }).format(); } catch { throw new Error("시간대를 확인해 주세요."); }
  if (v.quiet.enabled && v.quiet.start === v.quiet.end) throw new Error("시작과 끝 시간을 다르게 정해 주세요.");
  return { zone: v.zone, quiet: { enabled: !!v.quiet.enabled, start: v.quiet.start, end: v.quiet.end, approvals: !!v.quiet.approvals }, digest: { enabled: !!v.digest.enabled, time: v.digest.time } };
}

function clock(zone: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (at: number) => {
    const p = Object.fromEntries(f.formatToParts(at).map((p) => [p.type, p.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
}

/** Calendar time, not +24h: a gap fires at the first valid minute; a fold fires
 * once (first occurrence for a digest, last for the end of quiet hours). */
export function localFire(date: string, time: string, zone: string, last = false): number {
  const local = clock(zone);
  const wall = Date.parse(`${date}T${time}:00Z`);
  const offsets = new Set([-36, -12, 0, 12, 36].map((h) => {
    const at = wall + h * 3600_000;
    const p = local(at);
    return Date.parse(`${p.date}T${p.time}:00Z`) - at;
  }));
  // Includes half-hour and full-day calendar gaps without a minute-by-minute UTC scan.
  for (let minute = 0; minute <= 1440; minute++) {
    const w = wall + minute * 60_000;
    const expected = new Date(w).toISOString().slice(0, 16).replace("T", " ");
    const matches = [...offsets].map((o) => w - o).filter((at) => { const p = local(at); return `${p.date} ${p.time}` === expected; }).sort((a, b) => a - b);
    if (matches.length) return last ? matches.at(-1)! : matches[0]!;
  }
  throw new Error("다음 알림 시간을 계산하지 못했습니다.");
}
const dayAfter = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400_000).toISOString().slice(0, 10);
export function nextDaily(now: number, time: string, zone: string): number {
  const today = clock(zone)(now).date;
  for (let day = 0; day < 4; day++) { const at = localFire(dayAfter(today, day), time, zone); if (at > now) return at; }
  throw new Error("다음 알림 시간을 계산하지 못했습니다.");
}
export function quietEnd(now: number, prefs: NotificationPreferences): number | null {
  if (!prefs.quiet.enabled) return null;
  const { date } = clock(prefs.zone)(now);
  const { start, end } = prefs.quiet;
  if (start === end) return null;
  for (const day of [-1, 0]) {
    const from = dayAfter(date, day);
    const begins = localFire(from, start, prefs.zone);
    const ends = localFire(dayAfter(from, start > end ? 1 : 0), end, prefs.zone, true);
    if (now >= begins && now < ends) return ends;
  }
  return null;
}

export type DigestKind = "finished" | "waiting" | "failed" | "queued";
export interface DigestItem { threadId: string; title: string; projectId: string; project: string; kinds: DigestKind[]; queued: number }
export interface DailyDigest { id: string; at: number; since: number; items: DigestItem[]; omitted: number }
export function digestItem(t: Thread, project: string, since: number, approval = false): DigestItem | null {
  const kinds: DigestKind[] = [];
  if (t.state === "done" && (t.stateSince ?? t.updatedAt) >= since) kinds.push("finished");
  if (approval || t.state === "blocked" || t.state === "review") kinds.push("waiting");
  if (t.state === "failed" && (t.stateSince ?? t.updatedAt) >= since) kinds.push("failed");
  const queued = t.pendingInputs?.length ?? (!t.activeTurnId && t.pendingInput ? 1 : 0);
  if (queued) kinds.push("queued");
  return kinds.length ? { threadId: t.id, title: t.title, projectId: t.projectId, project, kinds, queued } : null;
}
export interface HeldCounts { total: number; approvals: number; finished: number; failed: number }
export function heldSummary(counts: HeldCounts): string {
  return [`알림 ${counts.total}건`, counts.finished && `완료 ${counts.finished}`, counts.approvals && `확인 필요 ${counts.approvals}`, counts.failed && `실패 ${counts.failed}`].filter(Boolean).join(" · ");
}
