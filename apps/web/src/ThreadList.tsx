import { timeLabel } from "./time.ts";
import {unseenCompletion} from "./workspaceLogic.ts";
import {useBulkSee,UndoBar} from "./Completions.tsx";
import { t as translate } from "./i18n/index.ts";
import { matchesQuery, statusLabel } from "./workspaceLogic.ts";
import { ChevronRight, Pin, X } from "lucide-react";
import { useNarrow } from "./panes.ts";
import { useState, useLayoutEffect, useRef } from "react";
import type { Thread } from "../../../packages/core/src/types.ts";
import { ThreadContext } from "./ThreadContext.tsx";
import { Ago, IconButton, Progress, StateDot, parseChecklist, useThreadStatus } from "./ui.tsx";
import { isUnread, useSeen } from "./unread.ts";
import { type PageCommand } from "./useYouhaness.ts";

const positions=new Map<string,{filter:string;query:string;top:number}>();
type Send = (cmd: PageCommand) => void;

export function ThreadList({ projectId,replies, workers, archived, onSelect, onClose, send }: { projectId:string;send: Send; replies: Map<string, number>; workers: Thread[]; archived: Thread[]; onSelect: (id: string) => void; onClose: () => void }) {
  const narrow=useNarrow();
  const [showArchived, setShowArchived] = useState(false);
  const seen = useSeen();
  const list=useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(positions.get(projectId)?.query??"");
  const [filter,setFilter]=useState(positions.get(projectId)?.filter??"");
  useLayoutEffect(()=>{const el=list.current;if(!el)return;el.scrollTop=positions.get(projectId)?.top??0;return ()=>{positions.set(projectId,{query,filter,top:el.scrollTop})}},[projectId,query,filter]);
  const {seeAll,undo,revert}=useBulkSee(send);
  const statusOf=useThreadStatus();
  // "Needs attention" holds everything that waits for the person, whatever it is called on the row.
  const inFilter=(t:Thread)=>{const {status}=statusOf(t);return filter==="blocked"?["blocked","decision","approval"].includes(status):status===filter};
  const visible = workers.filter(t => (!filter || (filter==="fresh"?unseenCompletion(t):inFilter(t))) && matchesQuery(query, t.title, t.checklist));
  const row = (t: Thread) => {
    const cl = parseChecklist(t.checklist);
    const unread = isUnread(t.id, replies, seen);
    return (
      <ThreadContext key={t.id} thread={t} send={send}><button className={`list-thread ${unseenCompletion(t)?"new-result":""} ${unread ? "unread" : ""}`} onClick={() => onSelect(t.id)}>
        <div className="lt-top">
          {unseenCompletion(t)?<span className="completion-count">✓</span>:<StateDot thread={t} />}
          {t.pinnedAt && <Pin size={12} />}<span className="lt-title" title={t.title}>{t.title}</span>
          {unread && <span className="unread-dot" title={translate("threadList.unread_reply")} />}
          {t.state === "done" && t.stateSince
            ? <time className="muted small" dateTime={new Date(t.stateSince).toISOString()} title={new Date(t.stateSince).toLocaleString()}>{timeLabel(t.stateSince)}</time>
            : <span className="muted small"><Ago ts={t.updatedAt} /></span>}
        </div>
        <div className="lt-sub">
          <span>{cl.current && statusOf(t).status === "working" ? cl.current : statusOf(t).label}</span>
          {t.state!=="done" && cl.steps.length > 0 && <Progress done={cl.done} total={cl.steps.length} />}
        </div>
      </button></ThreadContext>
    );
  };
  return (
    <aside className="pane">
      <header className="pane-head">
        {narrow?<button className="link-btn" onClick={onClose}>‹ {translate("threadList.project")}</button>:<h2>{translate("threadList.title")}</h2>}
        <span className="muted small">{translate("threadList.count", { count: workers.length })}</span>
        <div className="spacer" />
        {!narrow&&<IconButton label={translate("appHeader.close_right_pane")} shortcut="Ctrl J" onClick={onClose}><X size={16} /></IconButton>}
      </header>
      <div ref={list} className="pane-body">
        {workers.length>0 && <div className="thread-filters"><div className="filter-chips">{(["","fresh","working","review","blocked","failed","done"] as const).map(f=><button key={f} className="btn sm" aria-pressed={filter===f} onClick={()=>setFilter(f)}>{!f?translate("threadList.all"):f==="fresh"?translate("threadList.new_results"):statusLabel(f)}</button>)}</div></div>}
        {filter==="fresh"&&visible.length>0&&<button className="btn sm" onClick={()=>seeAll(visible)}>{translate("threadList.mark_all_seen")}</button>}
        {undo&&<UndoBar count={undo.length} onUndo={revert}/>}
        {workers.length === 0 && <div className="muted small pad">{translate("threadList.no_threads_yet_assign_a_task_in")}</div>}
        {(workers.length > 1 || query) && <input className="thread-search" type="search" value={query}
          placeholder={translate("threadList.search")} aria-label={translate("threadList.search")} onChange={e => setQuery(e.target.value)} />}
        {workers.length > 0 && !visible.length && <p role="status">{translate("statusBoard.none")}</p>}
        {visible.map(row)}
        {!query && !filter && archived.length > 0 && (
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
