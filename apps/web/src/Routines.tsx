import { formatDate, t as translate } from "./i18n/index.ts";
import { useState } from "react";
import { Pause, Play, Plus, Trash2 } from "lucide-react";
import type { Routine, RoutineOp, UiCommand } from "../../../packages/core/src/types.ts";

const EVERY: Array<[number, string]> = [
  [60, translate("routines.hourly")],
  [360, translate("routines.every_6_hours")],
  [1440, translate("routines.daily")],
  [10080, translate("routines.weekly")],
];

export function everyLabel(minutes: number): string {
  return EVERY.find(([m]) => m === minutes)?.[1] ?? (minutes % 60 ? translate("routines.every_minutes", { minutes }) : translate("routines.every_hours", { value: minutes / 60 }));
}

const when = (ts: number) => formatDate(ts, { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });

/** `datetime-local` value for a time, in this device's time zone. */
function localInput(ts: number): string {
  const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

function tomorrowNine(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

const requestId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * The project's recurring work: each run starts a new thread with the task. Every change is one
 * routine operation with the revision this page saw, applied at once (the full schedule screen
 * replaces this list later).
 */
export function RoutineList({ projectId, routines, send }: {
  projectId: string;
  routines: Routine[];
  send: (cmd: UiCommand) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [task, setTask] = useState("");
  const [every, setEvery] = useState(1440);
  const [first, setFirst] = useState(() => localInput(tomorrowNine()));
  const [code, setCode] = useState(false);
  const op = (o: RoutineOp) => send({ type: "routineOp", projectId, requestId: requestId(), op: o });
  const add = () => {
    const startAt = new Date(first).getTime();
    if (!title.trim() || !task.trim() || !Number.isFinite(startAt)) return;
    op({ op: "add", routine: { title: title.trim(), task: task.trim(), code, everyMinutes: every, startAt } });
    setAdding(false);
    setTitle("");
    setTask("");
  };
  return (
    <div className="routines">
      {routines.length === 0 && !adding && <span className="muted small">{translate("routines.no_routines_yet_you_can_also_ask")}</span>}
      <ul className="allow-list">
        {routines.map((r) => (
          <li key={r.id} className={r.paused || r.ended ? "paused" : ""}>
            <span>
              <b>{r.title}</b>
              <span className="muted small"> · {r.calendar ? `${r.calendar.kind} ${r.calendar.time}` : everyLabel(r.everyMinutes)} · {r.paused ? translate("routines.paused") : r.ended ? "—" : translate("routines.next", { value: when(r.nextAt) })}</span>
            </span>
            <span className="row-actions">
              {!r.paused && !r.ended && <button type="button" className="link small" onClick={() => send({ type: "runRoutine", projectId, routineId: r.id, requestId: requestId(), revision: r.revision ?? 0 })}>{translate("routines.run_now")}</button>}
              {!r.ended && (
                <button type="button" className="icon-btn" title={r.paused ? translate("routines.resume") : translate("routines.pause")} onClick={() => op({ op: r.paused ? "resume" : "pause", id: r.id, revision: r.revision ?? 0 })}>
                  {r.paused ? <Play size={13} /> : <Pause size={13} />}
                </button>
              )}
              <button type="button" className="icon-btn" title={translate("conversation.remove")} onClick={() => op({ op: "delete", id: r.id, revision: r.revision ?? 0 })}><Trash2 size={13} /></button>
            </span>
          </li>
        ))}
      </ul>
      {adding ? (
        <div className="routine-form">
          <input placeholder={translate("routines.name_e_g_summarize_the_morning_news")} maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea rows={3} placeholder={translate("routines.what_to_do_each_time_new_threads")} maxLength={4000} value={task} onChange={(e) => setTask(e.target.value)} />
          <div className="routine-when">
            <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>
              {EVERY.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
            </select>
            <input type="datetime-local" value={first} onChange={(e) => setFirst(e.target.value)} title={translate("routines.first_run")} />
            <label className="check"><input type="checkbox" checked={code} onChange={(e) => setCode(e.target.checked)} />{translate("routines.coding_task")}</label>
          </div>
          <div className="row-actions">
            <button type="button" className="btn ghost small" onClick={() => setAdding(false)}>{translate("backup.cancel")}</button>
            <button type="button" className="btn small" disabled={!title.trim() || !task.trim()} onClick={add}>{translate("mcp.add")}</button>
          </div>
        </div>
      ) : (
        <button type="button" className="link small" onClick={() => setAdding(true)}><Plus size={12} />{translate("routines.add_routine")}</button>
      )}
      <span className="muted small">{translate("routines.changes_apply_at_once")} {translate("routines.runs_while_a_pc_is_online_if")}</span>
    </div>
  );
}
