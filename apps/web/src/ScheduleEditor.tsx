/**
 * Adding or changing one routine: a centred card on a PC, a bottom sheet on a phone. What the
 * person types is kept while the routine runs or changes elsewhere; a save over a newer revision
 * is refused and the edits stay for the person to decide.
 */
import { AlertTriangle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cleanCalendar, deviceZone, instants, nextRun, offsetChanges, preview, ROUTINE_MIN_MINUTES, ROUTINE_TASK_MAX, ROUTINE_TITLE_MAX, ScheduleError, wallMinute } from "../../../packages/core/src/schedule.ts";
import type { Routine, RoutineOp, ScheduleCalendar, ScheduleErrorCode, ScheduleKind } from "../../../packages/core/src/types.ts";
import { ConfirmDialog } from "./Confirm.tsx";
import * as Dialog from "./Dialog.tsx";
import { t, type MessageKey } from "./i18n/index.ts";
import { DatePick, Segmented, TimePick, Toggles, ZonePick } from "./SchedulePickers.tsx";
import { addDays, calendarFor, errorText, monthNames, todayIn, weekdayNames, weekOrder, whenIn, zoneLabel } from "./scheduleView.ts";
import { SheetHandle } from "./SheetHandle.tsx";
import { useNarrow } from "./panes.ts";
import type { PageCommand, YouhanessState } from "./useYouhaness.ts";

type Mode = ScheduleKind | "interval";

interface Draft {
  projectId: string;
  title: string;
  task: string;
  code: boolean;
  mode: Mode;
  zone: string;
  time: string;
  date: string;
  instance: "earlier" | "later";
  days: number[];
  day: number;
  months: number[];
  until: string;
  everyHours: number;
}

export function initialDraft(routine: Routine | undefined, projectId: string, now: number): Draft {
  const c = routine?.calendar;
  const zone = c?.zone ?? deviceZone();
  const today = todayIn(zone, now);
  // An interval routine offers a calendar rule at its current time of day, without converting it.
  const wall = routine && !c ? wallMinute(routine.nextAt, zone) : undefined;
  return {
    projectId,
    title: routine?.title ?? "",
    task: routine?.task ?? "",
    code: routine?.code ?? false,
    mode: routine ? (c?.kind ?? "interval") : "daily",
    zone,
    time: c?.time ?? wall?.slice(11) ?? "09:00",
    date: c?.date ?? addDays(today, 1),
    instance: c?.instance ?? "earlier",
    days: c?.days ?? [new Date(Date.parse(`${today}T00:00Z`)).getUTCDay()],
    day: c?.day ?? 1,
    months: c?.months ?? [],
    until: c?.until ?? "",
    everyHours: routine ? routine.everyMinutes / 60 : 24,
  };
}

/** The rule a draft describes, its next runs, and what is wrong with it. */
export function draftSchedule(d: Draft, routine: Routine | undefined, now: number): { calendar?: ScheduleCalendar; times: number[]; error?: ScheduleErrorCode; dst: boolean; overlap: boolean } {
  if (d.mode === "interval") {
    const minutes = Math.round(d.everyHours * 60);
    if (!Number.isFinite(minutes) || minutes < ROUTINE_MIN_MINUTES) return { times: [], error: "interval", dst: false, overlap: false };
    const unchanged = routine && !routine.calendar && minutes === routine.everyMinutes;
    const nextAt = unchanged ? routine.nextAt : now + minutes * 60_000;
    return { times: routine?.ended ? [] : preview({ everyMinutes: minutes, nextAt }, 3), dst: false, overlap: false };
  }
  const draft = calendarFor({ kind: d.mode, zone: d.zone, time: d.time, date: d.date, instance: d.instance, days: d.days, day: d.day, months: d.months, until: d.until || undefined });
  let calendar: ScheduleCalendar;
  try {
    calendar = cleanCalendar(draft);
  } catch (err) {
    return { times: [], error: err instanceof ScheduleError ? err.code : "invalid", dst: false, overlap: false };
  }
  const overlap = d.mode === "once" && instants(`${d.date}T${d.time}`, d.zone).length > 1;
  const first = nextRun(calendar, now);
  if (first === undefined) return { calendar, times: [], error: "noFuture", dst: false, overlap };
  const times = preview({ calendar, everyMinutes: 1440, nextAt: first }, 3);
  // A run moved off its wall time (a skipped hour) or a change of offset between runs.
  const dst = offsetChanges(times, d.zone) || times.some((at) => wallMinute(at, d.zone).slice(11) !== d.time);
  return { calendar, times, dst, overlap };
}

function textError(d: Draft): ScheduleErrorCode | undefined {
  if (!d.title.trim()) return "titleEmpty";
  if (d.title.trim().length > ROUTINE_TITLE_MAX) return "titleTooLong";
  if (!d.task.trim()) return "taskEmpty";
  if (d.task.trim().length > ROUTINE_TASK_MAX) return "taskTooLong";
  return undefined;
}

const requestId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function ScheduleEditor({ state, send, projectId, routineId, onClose, onSaved }: {
  state: YouhanessState;
  send: (cmd: PageCommand) => void;
  projectId: string;
  /** Absent: a new routine. */
  routineId?: string;
  onClose: () => void;
  onSaved: (projectId: string, routineId: string) => void;
}) {
  const narrow = useNarrow();
  const live = state.projects.find((p) => p.id === projectId)?.routines?.find((r) => r.id === routineId);
  // What the editor started from: later project events do not touch the draft (S05).
  const [base, setBase] = useState<Routine | undefined>(live);
  const [now] = useState(Date.now);
  const [initial] = useState(() => initialDraft(live, projectId, now));
  const [draft, setDraft] = useState(initial);
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<ScheduleErrorCode | null>(null);
  const [touched, setTouched] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const editing = !!routineId;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const plan = useMemo(() => draftSchedule(draft, base, Date.now()), [draft, base]);
  const inputError = textError(draft);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => { setDraft((d) => ({ ...d, [key]: value })); setFailure(null); };

  useEffect(() => { if (!narrow) titleRef.current?.focus(); }, [narrow]);

  // The core's answer to the save.
  const reply = pending ? state.routineReplies[pending] : undefined;
  useEffect(() => {
    if (!reply || reply.type !== "routineOpResult") return;
    setPending(null);
    if (reply.ok) onSaved(reply.projectId, reply.routineId ?? routineId ?? "");
    else setFailure(reply.code ?? "invalid");
  }, [reply]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => {
    setTouched(true);
    const problem = inputError ?? plan.error;
    if (problem) { setFailure(problem); return; }
    const fields = {
      title: draft.title.trim(),
      task: draft.task.trim(),
      code: draft.code,
      ...(draft.mode === "interval" ? { everyMinutes: Math.round(draft.everyHours * 60) } : { calendar: plan.calendar! }),
    };
    const op: RoutineOp = editing
      ? { op: "update", id: routineId!, revision: base?.revision ?? 0, fields }
      : { op: "add", routine: fields };
    const id = requestId();
    setPending(id);
    setFailure(null);
    send({ type: "routineOp", projectId: draft.projectId, requestId: id, op });
  };

  const attemptClose = () => {
    if (dirty && !pending) { setDiscarding(true); return false; }
    onClose();
    return true;
  };

  const kinds: Mode[] = [...(base && !base.calendar ? ["interval" as const] : []), "once", "daily", "weekdays", "weekly", "monthly"];
  const weekdays = weekdayNames("short");
  const weekdaysLong = weekdayNames("long");
  const months = monthNames("short");
  const monthsLong = monthNames("long");
  const project = state.projects.find((p) => p.id === draft.projectId);
  const shownError = failure ?? (touched ? inputError ?? plan.error : plan.error === "noFuture" || plan.error === "dayNotInMonths" || plan.error === "days" ? plan.error : undefined);
  const today = todayIn(draft.zone);

  return (
    <Dialog.Root open onOpenChange={(open) => (open ? undefined : attemptClose())}>
      <Dialog.Portal>
        <Dialog.Overlay className="overlay sched-editor-overlay" />
        <Dialog.Content title={editing ? t("schedule.editor.edit") : t("schedule.editor.new")} className="dialog sched-editor" aria-describedby={undefined}
          onInteractOutside={(e) => e.preventDefault()}>
          {narrow && <SheetHandle onClose={attemptClose} />}
          <form className="sched-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <label>
              <span className="sched-label-row">{t("schedule.editor.name")}<span className="muted small">{draft.title.trim().length}/{ROUTINE_TITLE_MAX}</span></span>
              <input ref={titleRef} value={draft.title} placeholder={t("schedule.editor.name_placeholder")} aria-invalid={touched && (inputError === "titleEmpty" || inputError === "titleTooLong")} onChange={(e) => set("title", e.target.value)} />
            </label>
            <label>
              <span className="sched-label-row">{t("schedule.editor.task")}<span className="muted small">{draft.task.trim().length}/{ROUTINE_TASK_MAX}</span></span>
              <textarea rows={narrow ? 3 : 4} value={draft.task} placeholder={t("schedule.editor.task_placeholder")} aria-invalid={touched && (inputError === "taskEmpty" || inputError === "taskTooLong")} onChange={(e) => set("task", e.target.value)} />
            </label>
            {editing ? (
              <div className="sched-field"><span className="sched-field-label">{t("schedule.field.project")}</span><span>{project?.name}</span></div>
            ) : (
              <label>
                {t("schedule.field.project")}
                <select value={draft.projectId} onChange={(e) => set("projectId", e.target.value)}>
                  {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}

            <div className="sched-field">
              <span className="sched-field-label">{t("schedule.field.rule")}</span>
              <Segmented label={t("schedule.field.rule")} value={draft.mode} onChange={(v) => set("mode", v)}
                options={kinds.map((k) => ({ value: k, label: t(`schedule.kind.${k}` as MessageKey) }))} />
            </div>

            {draft.mode === "interval" ? (
              <div className="sched-note">
                <label className="sched-inline">
                  {t("schedule.editor.every_hours")}
                  <input type="number" min={0.25} step={0.25} value={draft.everyHours} onChange={(e) => set("everyHours", Number(e.target.value))} />
                </label>
                <p className="muted small">{t("schedule.editor.interval_note")}</p>
                <button type="button" className="btn sm" onClick={() => set("mode", "daily")}>{t("schedule.editor.switch_calendar")}</button>
              </div>
            ) : (
              <>
                {draft.mode === "once" && (
                  <div className="sched-field">
                    <span className="sched-field-label">{t("schedule.field.date")}</span>
                    <DatePick label={t("schedule.field.date")} value={draft.date} today={today} onChange={(v) => set("date", v)} />
                  </div>
                )}
                {draft.mode === "weekly" && (
                  <div className="sched-field">
                    <span className="sched-field-label">{t("schedule.field.days")}</span>
                    <Toggles label={t("schedule.field.days")} value={draft.days} onChange={(v) => set("days", v)}
                      options={weekOrder().map((d) => ({ value: d, label: weekdays[d]!, long: weekdaysLong[d] }))} />
                  </div>
                )}
                {draft.mode === "monthly" && (
                  <label>
                    {t("schedule.field.day")}
                    <select value={draft.day} onChange={(e) => set("day", Number(e.target.value))}>
                      {Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={i + 1}>{t("schedule.editor.day_n", { day: i + 1 })}</option>)}
                      <option value={0}>{t("schedule.editor.last_day")}</option>
                    </select>
                  </label>
                )}
                <div className="sched-when">
                  <div className="sched-field">
                    <span className="sched-field-label">{t("schedule.field.time")}</span>
                    <TimePick label={t("schedule.field.time")} value={draft.time} onChange={(v) => set("time", v)} />
                  </div>
                  <label className="sched-zone-field">
                    {t("schedule.field.zone")}
                    <ZonePick label={t("schedule.field.zone")} value={draft.zone} onChange={(v) => set("zone", v)} />
                  </label>
                </div>
                {plan.overlap && (
                  <div className="sched-field">
                    <span className="sched-field-label">{t("schedule.editor.instance_label")}</span>
                    <Segmented label={t("schedule.editor.instance_label")} value={draft.instance} onChange={(v) => set("instance", v)}
                      options={[{ value: "earlier", label: t("schedule.editor.instance_earlier") }, { value: "later", label: t("schedule.editor.instance_later") }]} />
                  </div>
                )}
                {draft.mode !== "once" && (
                  <details className="sched-more" open={draft.months.length > 0 || !!draft.until}>
                    <summary>{t("schedule.editor.more_options")}</summary>
                    <div className="sched-field">
                      <span className="sched-field-label">{t("schedule.field.months")}</span>
                      <Toggles label={t("schedule.field.months")} value={draft.months} onChange={(v) => set("months", v)}
                        options={months.map((m, i) => ({ value: i + 1, label: m, long: monthsLong[i] }))} />
                      <span className="muted small">{t("schedule.editor.months_hint")}</span>
                    </div>
                    <div className="sched-field">
                      <span className="sched-field-label">{t("schedule.field.until")}</span>
                      <DatePick label={t("schedule.field.until")} value={draft.until} today={today} clearLabel={t("schedule.editor.until_none")} onChange={(v) => set("until", v)} />
                    </div>
                  </details>
                )}
              </>
            )}

            <label className="check">
              <input type="checkbox" checked={draft.code} onChange={(e) => set("code", e.target.checked)} />
              {t("schedule.field.code")}
            </label>

            <section className="sched-preview" aria-live="polite">
              <b>{t("schedule.editor.preview", { zone: zoneLabel(draft.mode === "interval" ? deviceZone() : draft.zone) })}</b>
              {plan.times.length ? (
                <ol>{plan.times.map((at) => <li key={at}>{whenIn(at, draft.mode === "interval" ? deviceZone() : draft.zone)}</li>)}</ol>
              ) : <span className="muted small">{t("schedule.editor.preview_none")}</span>}
              {plan.dst && <p className="sched-warn"><AlertTriangle size={14} aria-hidden />{t("schedule.editor.dst_warning")}</p>}
            </section>

            {shownError && (
              <p className="sched-error" role="alert">
                {shownError === "changed" ? t("schedule.editor.changed_elsewhere") : errorText(shownError)}
                {shownError === "changed" && live && (
                  <button type="button" className="link" onClick={() => { setBase(live); setFailure(null); }}>{t("schedule.editor.keep_mine")}</button>
                )}
              </p>
            )}
            <div className="dialog-actions">
              <button type="button" className="btn ghost" onClick={attemptClose}>{t("backup.cancel")}</button>
              <button type="submit" className="btn primary" disabled={!!pending || (editing && !dirty && base === live)}>{pending ? t("schedule.editor.saving") : t("mcp.save")}</button>
            </div>
          </form>
          <ConfirmDialog open={discarding} onOpenChange={setDiscarding} title={t("schedule.editor.discard_title")} confirm={t("schedule.editor.discard")} onConfirm={onClose}>
            <p>{t("schedule.editor.discard_body")}</p>
          </ConfirmDialog>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

