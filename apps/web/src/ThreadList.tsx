import { t as translate } from "./i18n/index.ts";
import { matchesQuery } from "./workspaceLogic.ts";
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
  const [query, setQuery] = useState("");
  const visible = workers.filter(t => matchesQuery(query, t.title, t.checklist));
  const row = (t: Thread) => {
    const cl = parseChecklist(t.checklist);
    const unread = isUnread(t.id, replies, seen);
    return (
      <ThreadContext key={t.id} thread={t} send={send}><button className={`list-thread ${unread ? "unread" : ""}`} onClick={() => onSelect(t.id)}>
        <div className="lt-top">
          <StateDot state={t.state} />
          {t.pinnedAt && <Pin size={12} />}<span className="lt-title" title={t.title}>{t.title}</span>
          {unread && <span className="unread-dot" title={translate("threadList.unread_reply")} />}
          {t.state === "done" && t.stateSince
            ? <time className="muted small" dateTime={new Date(t.stateSince).toISOString()} title={new Date(t.stateSince).toLocaleString()}>{new Date(t.stateSince).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
            : <span className="muted small"><Ago ts={t.updatedAt} /></span>}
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
        <h2>{translate("threadList.title")}</h2>
        <span className="muted small">{translate("threadList.count", { count: workers.length })}</span>
        <div className="spacer" />
        <IconButton label={translate("appHeader.close_right_pane")} shortcut="Ctrl J" onClick={onClose}><X size={16} /></IconButton>
      </header>
      <div className="pane-body">
        {workers.length === 0 && <div className="muted small pad">{translate("threadList.no_threads_yet_assign_a_task_in")}</div>}
        {(workers.length > 1 || query) && <input className="thread-search" type="search" value={query}
          placeholder={translate("threadList.search")} aria-label={translate("threadList.search")} onChange={e => setQuery(e.target.value)} />}
        {workers.length > 0 && !visible.length && <p role="status">{translate("statusBoard.none")}</p>}
        {visible.map(row)}
        {!query && archived.length > 0 && (
          <>
            <button className={`side-label toggle ${showArchived ? "open" : ""}`} onClick={() => setShowArchived(!showArchived)}>
              <ChevronRight size={12} />{translate("threadList.archive")}{" "}{archived.length}
            </button>
            {showArchived && archived.map(row)}
          </>
        )}
      </div>
    </aside>
  );
}
