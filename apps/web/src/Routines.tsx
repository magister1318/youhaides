import { useState } from "react";
import { Pause, Play, Plus, Trash2 } from "lucide-react";
import type { Routine } from "../../../packages/core/src/types.ts";

const EVERY: Array<[number, string]> = [
  [60, "매시간"],
  [360, "6시간마다"],
  [1440, "매일"],
  [10080, "매주"],
];

export function everyLabel(minutes: number): string {
  return EVERY.find(([m]) => m === minutes)?.[1] ?? (minutes % 60 ? `${minutes}분마다` : `${minutes / 60}시간마다`);
}

const when = (ts: number) => new Date(ts).toLocaleString("ko-KR", { month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });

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

/**
 * The project's recurring work: each run starts a new thread with the task. Edits are kept
 * here until the settings dialog is saved; "지금 실행" runs a saved routine at once.
 */
export function RoutineList({ routines, onChange, onRunNow, saved }: {
  routines: Routine[];
  onChange: (r: Routine[]) => void;
  onRunNow: (id: string) => void;
  saved: Set<string>;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [task, setTask] = useState("");
  const [every, setEvery] = useState(1440);
  const [first, setFirst] = useState(() => localInput(tomorrowNine()));
  const [code, setCode] = useState(false);
  const add = () => {
    const nextAt = new Date(first).getTime();
    if (!title.trim() || !task.trim() || !Number.isFinite(nextAt)) return;
    onChange([...routines, { id: "", title: title.trim(), task: task.trim(), code, everyMinutes: every, nextAt }]);
    setAdding(false);
    setTitle("");
    setTask("");
  };
  return (
    <div className="routines">
      {routines.length === 0 && !adding && <span className="muted small">없습니다. 코디네이터에게 "매일 아침 9시에 …해 줘"라고 해도 만들어집니다.</span>}
      <ul className="allow-list">
        {routines.map((r, i) => (
          <li key={r.id || i} className={r.paused ? "paused" : ""}>
            <span>
              <b>{r.title}</b>
              <span className="muted small"> · {everyLabel(r.everyMinutes)} · {r.paused ? "멈춤" : `다음 ${when(r.nextAt)}`}</span>
            </span>
            <span className="row-actions">
              {r.id && saved.has(r.id) && <button type="button" className="link small" onClick={() => onRunNow(r.id)}>지금 실행</button>}
              <button type="button" className="icon-btn" title={r.paused ? "다시 켜기" : "멈추기"} onClick={() => onChange(routines.map((x) => (x === r ? { ...x, paused: !x.paused } : x)))}>
                {r.paused ? <Play size={13} /> : <Pause size={13} />}
              </button>
              <button type="button" className="icon-btn" title="지우기" onClick={() => onChange(routines.filter((x) => x !== r))}><Trash2 size={13} /></button>
            </span>
          </li>
        ))}
      </ul>
      {adding ? (
        <div className="routine-form">
          <input placeholder="이름 (예: 아침 뉴스 요약하기)" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea rows={3} placeholder="매번 할 일. 새 스레드가 이 내용으로 시작합니다." value={task} onChange={(e) => setTask(e.target.value)} />
          <div className="routine-when">
            <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>
              {EVERY.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
            </select>
            <input type="datetime-local" value={first} onChange={(e) => setFirst(e.target.value)} title="처음 실행할 시간" />
            <label className="check"><input type="checkbox" checked={code} onChange={(e) => setCode(e.target.checked)} /> 코드 작업</label>
          </div>
          <div className="row-actions">
            <button type="button" className="btn ghost small" onClick={() => setAdding(false)}>취소</button>
            <button type="button" className="btn small" disabled={!title.trim() || !task.trim()} onClick={add}>추가</button>
          </div>
        </div>
      ) : (
        <button type="button" className="link small" onClick={() => setAdding(true)}><Plus size={12} /> 반복 작업 추가</button>
      )}
      <span className="muted small">켜져 있는 PC가 있을 때 실행됩니다. PC가 모두 꺼져 있던 동안 놓친 실행은 한 번만 합니다.</span>
    </div>
  );
}
