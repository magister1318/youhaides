import { isOpenDecision } from "./workspaceLogic.ts";
import { t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Approval, Decision, Project, Snapshot, Thread } from "../../../packages/core/src/types.ts";
import { ApprovalCard, DecisionCard } from "./Conversation.tsx";
import type { YouhanessState, PageCommand } from "./useYouhaness.ts";
import { StateDot } from "./ui.tsx";
import { useNarrow } from "./panes.ts";

export type Waiting = { thread: Thread } & ({ approval: Approval } | { decision: Decision });

/** Approvals and decisions in a project's threads that wait for the person, oldest first. */
export function waitingIn(s: Snapshot, projectId: string): Waiting[] {
  const threads = new Map(s.threads.filter((t) => t.projectId === projectId).map((t) => [t.id, t]));
  const out: Array<Waiting & { at: number }> = [];
  for (const a of s.approvals) {
    const thread = threads.get(a.threadId);
    if (thread) out.push({ thread, approval: a, at: a.createdAt });
  }
  for (const d of s.decisions) {
    const thread = threads.get(d.threadId);
    if (thread && isOpenDecision(d) && !thread.archived) out.push({ thread, decision: d, at: d.createdAt });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * "N things need you" above the project chat: every approval and decision of the project's
 * threads, answerable right here, including project-chat requests opened by the PWA shortcut.
 */
export function Inbox({ state, send, project, onSelect, openRequest = 0 }: { state: YouhanessState; send: (cmd: PageCommand) => void; project: Project; onSelect: (id: string) => void; openRequest?: number }) {
  const items = waitingIn(state, project.id);
  const narrow = useNarrow();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [choice,choose]=useState("");
  const ids=items.map(w=>"approval" in w?w.approval.id:w.decision.id);
  const selected=ids.includes(choice)?choice:ids[0];
  const open = expanded ?? !narrow;
  useEffect(() => { if (openRequest) setExpanded(true); }, [openRequest]);
  if (!items.length) return null;
  return (
    <div className={`inbox ${open ? "open" : ""}`}>
      <button className="inbox-head" onClick={() => setExpanded(!open)} aria-expanded={open}>
        <ChevronRight size={15} className="chev" />
        <b>{translate("inbox.attention_count", { count: items.length })}</b>
        <span className="muted small">{translate("inbox.threads_pause_while_waiting_for_your_answer")}</span>
      </button>
      {open && (
        <div className="inbox-list">
          {items.map((w,i) => (
            <div key={"approval" in w ? w.approval.id : w.decision.id} className="inbox-item">
              <button className="link inbox-thread" onClick={() => onSelect(w.thread.id)}>
                <StateDot thread={w.thread} /> {w.thread.title}
              </button>
              {items.length>1&&<button className="icon-btn" aria-label={w.thread.title} aria-expanded={selected===ids[i]} onClick={()=>choose(ids[i]!)}><ChevronRight size={16}/></button>}
              <div hidden={selected!==ids[i]}>{"approval" in w ? <ApprovalCard a={w.approval} send={send} /> : <DecisionCard d={w.decision} send={send} />}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
