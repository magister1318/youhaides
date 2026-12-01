import { ChevronRight, Pin, X } from "lucide-react";
import { useState } from "react";
import type { Thread } from "../../../packages/core/src/types.ts";
import { ThreadContext } from "./ThreadContext.tsx";
import { Ago, IconButton, Progress, STATE_LABEL, StateDot, parseChecklist } from "./ui.tsx";
import { isUnread, useSeen } from "./unread.ts";
import { type PageCommand } from "./useYouhaness.ts";

type Send = (cmd: PageCommand) => void;

export function ThreadList({ replies, workers, archived, onSelect, onClose, send }: { send: Send; replies: Map<string, number>; workers: Thread[]; archived: Thread[]; onSelect: (id: string) => void; onClose: () => void }) {
  const [showArchived, setShowArchived] = useState(false);
  const seen = useSeen();
  const pinned = workers.filter((t) => t.pinnedAt);
  const active = workers.filter((t) => !t.pinnedAt && t.state !== "done" && t.state !== "review");
  const review = workers.filter((t) => !t.pinnedAt && t.state === "review");
  const done = workers.filter((t) => !t.pinnedAt && t.state === "done");
  const row = (t: Thread) => {
    const cl = parseChecklist(t.checklist);
    const unread = isUnread(t.id, replies, seen);
    return (
      <ThreadContext key={t.id} thread={t} send={send}><button className={`list-thread ${unread ? "unread" : ""}`} onClick={() => onSelect(t.id)}>
        <div className="lt-top">
          <StateDot state={t.state} />
          {t.pinnedAt && <Pin size={12} />}<span className="lt-title">{t.title}</span>
          {unread && <span className="unread-dot" title="읽지 않은 답장" />}
          <span className="muted small"><Ago ts={t.updatedAt} /></span>
        </div>
        <div className="lt-sub">
          <span>{cl.current && t.state === "working" ? cl.current : STATE_LABEL[t.state]}</span>
          {cl.steps.length > 0 && <Progress done={cl.done} total={cl.steps.length} />}
        </div>
      </button></ThreadContext>
    );
  };
  return (
    <aside className="pane">
      <header className="pane-head">
        <h2>스레드</h2>
        <span className="muted small">{workers.length}개</span>
        <div className="spacer" />
        <IconButton label="오른쪽 창 닫기" shortcut="Ctrl J" onClick={onClose}><X size={16} /></IconButton>
      </header>
      <div className="pane-body">
        {workers.length === 0 && <div className="muted small pad">아직 스레드가 없습니다. 프로젝트 채팅에서 일을 맡기면 여기에 생깁니다.</div>}
        {pinned.length > 0 && <div className="side-label">고정</div>}
        {pinned.map(row)}
        {active.length > 0 && <div className="side-label">진행 중</div>}
        {active.map(row)}
        {review.length > 0 && <div className="side-label">검토 대기</div>}
        {review.map(row)}
        {done.length > 0 && <div className="side-label">완료</div>}
        {done.map(row)}
        {archived.length > 0 && (
          <>
            <button className={`side-label toggle ${showArchived ? "open" : ""}`} onClick={() => setShowArchived(!showArchived)}>
              <ChevronRight size={12} /> 보관함 {archived.length}
            </button>
            {showArchived && archived.map(row)}
          </>
        )}
      </div>
    </aside>
  );
}
