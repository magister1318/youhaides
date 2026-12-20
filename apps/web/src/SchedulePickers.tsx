/**
 * Date, time and zone choosers for schedules. They show the app's language (not the browser's or
 * the OS's): month and weekday names and the first day of the week come from Intl with the app
 * locale. All are usable with the keyboard alone.
 */
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { deviceZone } from "../../../packages/core/src/schedule.ts";
import { t } from "./i18n/index.ts";
import { dateText, hourText, monthGrid, monthTitle, moveDate, weekdayNames, weekOrder, weekStart, zoneList } from "./scheduleView.ts";

const pad = (n: number) => String(n).padStart(2, "0");

/** A button that opens a month grid. Arrow keys move by day and week, Page Up/Down by month, Enter picks. */
export function DatePick({ label, value, onChange, today, clearLabel }: {
  label: string;
  value: string;
  onChange: (date: string) => void;
  /** The date the grid opens on when there is no value. */
  today: string;
  /** Offers clearing the date, with this text for "no date". */
  clearLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(value || today);
  const root = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const start = weekStart();
  const [year, month] = focus.split("-").map(Number) as [number, number];
  const names = weekdayNames("narrow");
  const longNames = weekdayNames("long");

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
  // Keep keyboard focus on the focused day as it moves.
  useEffect(() => {
    if (open) grid.current?.querySelector<HTMLButtonElement>(`[data-date="${focus}"]`)?.focus();
  }, [open, focus]);

  const close = () => { setOpen(false); trigger.current?.focus(); };
  const pick = (date: string) => { onChange(date); close(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    const next = moveDate(focus, e.key, start);
    if (next) { e.preventDefault(); setFocus(next); }
  };
  const shift = (n: number) => setFocus(moveDate(focus, n < 0 ? "PageUp" : "PageDown", start)!);

  return (
    <div className="sched-date" ref={root}>
      <button ref={trigger} type="button" className="btn sched-pick" aria-label={`${label}: ${value ? dateText(value) : clearLabel ?? ""}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { setFocus(value || today); setOpen(!open); }}>
        <CalendarDays size={15} aria-hidden />
        <span>{value ? dateText(value) : clearLabel}</span>
      </button>
      {open && (
        <div className="sched-calendar" id={id} role="dialog" aria-label={label} onKeyDown={onKey}>
          <div className="sched-month">
            <button type="button" className="icon-btn" aria-label={t("schedule.picker.prev_month")} onClick={() => shift(-1)}><ChevronLeft size={16} /></button>
            <b aria-live="polite">{monthTitle(year, month)}</b>
            <button type="button" className="icon-btn" aria-label={t("schedule.picker.next_month")} onClick={() => shift(1)}><ChevronRight size={16} /></button>
          </div>
          <div className="sched-grid" role="grid" ref={grid}>
            <div role="row" className="sched-week">
              {weekOrder(start).map((d) => <span key={d} role="columnheader" aria-label={longNames[d]}>{names[d]}</span>)}
            </div>
            {monthGrid(year, month, start).map((row, i) => (
              <div role="row" className="sched-week" key={i}>
                {row.map((date, j) => date ? (
                  <button key={date} type="button" role="gridcell" data-date={date} tabIndex={date === focus ? 0 : -1}
                    aria-selected={date === value} aria-current={date === today ? "date" : undefined} aria-label={dateText(date)}
                    className={date === value ? "on" : undefined} onClick={() => pick(date)}>
                    {Number(date.slice(8))}
                  </button>
                ) : <span key={`e${j}`} role="gridcell" />)}
              </div>
            ))}
          </div>
          {clearLabel && value && <button type="button" className="btn ghost sm sched-clear" onClick={() => { onChange(""); close(); }}>{clearLabel}</button>}
        </div>
      )}
    </div>
  );
}

/** Hour and minute as two lists, with hour names in the app's language ("9 AM", "오전 9시", "9時"). */
export function TimePick({ label, value, onChange }: { label: string; value: string; onChange: (time: string) => void }) {
  const [h, m] = value.split(":").map(Number) as [number, number];
  return (
    <div className="sched-time" role="group" aria-label={label}>
      <select aria-label={t("schedule.picker.hour")} value={h} onChange={(e) => onChange(`${pad(Number(e.target.value))}:${pad(m)}`)}>
        {Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{hourText(i)}</option>)}
      </select>
      <span aria-hidden>:</span>
      <select aria-label={t("schedule.picker.minute")} value={m} onChange={(e) => onChange(`${pad(h)}:${pad(Number(e.target.value))}`)}>
        {Array.from({ length: 60 }, (_, i) => <option key={i} value={i}>{pad(i)}</option>)}
      </select>
    </div>
  );
}

/** IANA zones, the device's first and marked. */
export function ZonePick({ label, value, onChange }: { label: string; value: string; onChange: (zone: string) => void }) {
  const [zones] = useState(() => zoneList([value]));
  const here = deviceZone();
  return (
    <select className="sched-zone" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {zones.map((z) => <option key={z} value={z}>{z === here ? t("schedule.zone_device", { zone: z }) : z}</option>)}
    </select>
  );
}

/** A row of choices where one is on, like a segmented control. Arrow keys move between them. */
export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (e: KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + options.length) % options.length;
    onChange(options[next]!.value);
    refs.current[next]?.focus();
  };
  return (
    <div className="sched-seg" role="radiogroup" aria-label={label}>
      {options.map((o, i) => (
        <button key={o.value} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1} className={o.value === value ? "on" : undefined}
          onClick={() => onChange(o.value)} onKeyDown={(e) => onKey(e, i)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Toggle buttons for several choices (weekdays, months). */
export function Toggles({ label, options, value, onChange }: {
  label: string;
  options: Array<{ value: number; label: string; long?: string }>;
  value: number[];
  onChange: (v: number[]) => void;
}) {
  return (
    <div className="sched-toggles" role="group" aria-label={label}>
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button key={o.value} type="button" aria-pressed={on} aria-label={o.long} className={on ? "on" : undefined}
            onClick={() => onChange(on ? value.filter((v) => v !== o.value) : [...value, o.value].sort((a, b) => a - b))}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

