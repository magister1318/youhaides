import { ENGINES, engineOf } from "../../../packages/core/src/engines.ts";
import { CompletionDialog } from "./Completions.tsx";
import { finishedWorker, unseenCompletion } from "./workspaceLogic.ts";
import { t as translate } from "./i18n/index.ts";
import { Bell, FolderPlus, ListTree, X, PanelLeftClose, Pin, PinOff, Plug, Search, Settings, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Project, RunnerInfo } from "../../../packages/core/src/types.ts";
import { ConfirmDialog } from "./Confirm.tsx";
import { waitingIn } from "./Inbox.tsx";
import { useNotificationPermission } from "./notify.ts";
import { RunnerAccount } from "./Runners.tsx";
import { ScheduleNavButton } from "./ScheduleManager.tsx";
import { IconButton, UsageBar, windowLabel } from "./ui.tsx";
import { type YouhanessState, type PageCommand } from "./useYouhaness.ts";
import { isRemote } from "./phone/link.ts";

type Send = (cmd: PageCommand) => void;

export function Sidebar({ state, send, runner, onMcp, onSettings, onBoard, activeProject, onSelect, onNew, onSearch, onCollapse }: {
  state: YouhanessState;
  send: Send;
  runner: RunnerInfo | null;
  onMcp: () => void;
  onSettings: () => void;
  onBoard: () => void;
  activeProject: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSearch: () => void;
  onCollapse: () => void;
}) {
  const engine = engineOf(state.projects.find(p => p.id === activeProject));
  const usage = engine === "claude" && runner?.online ? runner.claudeUsage : null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!usage) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [usage]);
  const windows = [usage?.primary, usage?.secondary].filter(w => w && (!w.resetsAt || w.resetsAt > now));
  const notif = useNotificationPermission();
  const [inbox,setInbox]=useState("");
  const [deleting, setDeleting] = useState<Project | null>(null);
  // Pinned first; then the order the person dragged them into, with projects made since on top;
  // with no order yet, the ones with the latest activity.
  const projects = useMemo(() => {
    const last = new Map<string, number>();
    for (const t of state.threads) last.set(t.projectId, Math.max(last.get(t.projectId) ?? 0, t.updatedAt));
    const at = (p: Project) => last.get(p.id) ?? p.createdAt;
    const placed = (p: Project) => (p.order === undefined ? -1 : p.order);
    return [...state.projects].sort(
      (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || placed(a) - placed(b) || (a.order === undefined && b.order === undefined ? at(b) - at(a) : b.createdAt - a.createdAt),
    );
  }, [state.projects, state.threads]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const drop = (target: string) => {
    if (!dragging || dragging === target) return;
    const ids = projects.map((p) => p.id).filter((id) => id !== dragging);
    ids.splice(ids.indexOf(target) + (projects.findIndex((p) => p.id === dragging) < projects.findIndex((p) => p.id === target) ? 1 : 0), 0, dragging);
    send({ type: "reorderProjects", ids });
  };
  const deletingThreads = deleting ? state.threads.filter((t) => t.projectId === deleting.id && t.kind === "worker") : [];
  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <img className="logo" src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />{translate("sidebar.youhaness")}{" "}<span className="brand-sub">{translate("sidebar.for_codex")}</span>
        </div>
        <IconButton label={translate("sidebar.collapse_sidebar")} shortcut="Ctrl B" onClick={onCollapse}>
          <PanelLeftClose className="pc-collapse" size={17} /><X className="mobile-collapse" size={18}/>
        </IconButton>
      </div>

      <div className="sidebar-actions">
        <button className="side-btn" onClick={onNew}>
          <FolderPlus size={16} />{translate("app.new_project")}{" "}</button>
        <button className="side-btn" onClick={onSearch}>
          <Search size={16} />{translate("sidebar.search")}{" "}<kbd>Ctrl K</kbd>
        </button>
        <button className="side-btn" onClick={onBoard}><ListTree size={16} />{translate("sidebar.status_board")}</button>
        <ScheduleNavButton state={state} />
        <button className="side-btn" onClick={onMcp}>
          <Plug size={16} />{translate("sidebar.mcp_servers")}{" "}</button>
        <button className="side-btn" onClick={onSettings}>
          <Settings size={16} />{translate("sidebar.settings")}{" "}</button>
      </div>

      <div className="side-label">{translate("sidebar.projects")}</div>
      {state.projects.filter(p=>p.id===inbox).map(p=><CompletionDialog key={p.id} project={p} threads={state.threads} send={send} onSelect={onSelect} onClose={()=>setInbox("")}/>)}
      <nav className="projects">
        {state.projects.length === 0 && <div className="muted small pad">{translate("sidebar.no_projects_yet")}</div>}
        {projects.map((p) => {
          // Threads live in the project chat and the right pane, not here.
          const working = state.threads.filter((t) => t.projectId === p.id && t.kind === "worker" && t.state === "working").length;
          const attention = new Set(waitingIn(state, p.id).filter(item => !item.thread.archived).map(item => item.thread.id));
          for (const t of state.threads) {
            if (t.projectId === p.id && !t.archived && ["review", "blocked", "failed"].includes(t.state)) attention.add(t.id);
          }
          const waiting = attention.size;
          const results=state.threads.filter(t=>t.projectId===p.id&&finishedWorker(t)), fresh=results.filter(unseenCompletion).length;
          return (
            <div
              key={p.id}
              className={`project-item ${activeProject === p.id ? "active" : ""} ${dropOn === p.id && dragging !== p.id ? "drop-on" : ""} ${dragging === p.id ? "dragging" : ""}`}
              draggable
              title={translate("sidebar.drag_to_reorder")}
              onDragStart={(e) => (e.dataTransfer.setData("text/plain", p.name), (e.dataTransfer.effectAllowed = "move"), setDragging(p.id))}
              onDragEnd={() => (setDragging(null), setDropOn(null))}
              onDragOver={(e) => dragging && (e.preventDefault(), setDropOn(p.id))}
              onDragLeave={() => setDropOn((d) => (d === p.id ? null : d))}
              onDrop={(e) => (e.preventDefault(), drop(p.id), setDragging(null), setDropOn(null))}
            >
              <button className="project-btn" onClick={() => onSelect(p.coordinatorThreadId)}>
                <span className="project-name">{p.name}</span>
                {waiting > 0 && <span className="count waiting" title={translate("sidebar.items_need_attention", { waiting })}>{waiting}</span>}
                {working > 0 && <span className={`count ${waiting ? "next" : ""}`} title={translate("sidebar.threads_working", { working })}>{working}</span>}
              </button>
              {results.length>0 && <button className="completion-open" title={translate("sidebar.completed")} onClick={()=>setInbox(p.id)}><span className="completion-count">✓ {fresh||""}</span></button>}
              {p.pinned && <Pin size={12} className="pinned-mark" aria-label={translate("sidebar.pinned")} />}
              <button className="hover-btn" title={p.pinned ? translate("sidebar.unpin") : translate("sidebar.pin_to_top")} onClick={() => send({ type: "updateProject", projectId: p.id, pinned: !p.pinned })}>
                {p.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              </button>
              <button className="hover-btn" title={translate("sidebar.delete_project")} onClick={() => setDeleting(p)}>
                <Trash2 size={14} />
              </button>
            </div>
          );
        })}
      </nav>

      {!isRemote && notif.supported && notif.permission === "default" && (
        <button className="side-btn notice" onClick={notif.ask}>
          <Bell size={16} />{translate("sidebar.enable_desktop_notifications")}{" "}</button>
      )}
      {engine === "codex" ? <RunnerAccount runner={runner} send={send} /> : (
        <div className="usage-box" aria-live="polite">
          <strong>{ENGINES[engine].name}</strong>
          {windows.length ? windows.map(w => w && <UsageBar key={w.windowMins} label={windowLabel(w.windowMins, translate("runners.short_term"))} w={w} />)
            : <span className="muted small">{translate("engine.unavailable")}</span>}
        </div>
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title={translate("sidebar.delete_the_project", { value: deleting?.name ?? "" })}
        confirm={translate("sidebar.delete_project_2")}
        onConfirm={() => deleting && send({ type: "deleteProject", projectId: deleting.id })}
      >
        <p>{translate("sidebar.the_coordinator_chat_and")}{" "}{deletingThreads.length}{translate("sidebar.thread_chats_and_their_output_listings_will")}</p>
        {deletingThreads.some((t) => t.state === "working") && <p className="warn-text">{translate("sidebar.the")}{" "}{deletingThreads.filter((t) => t.state === "working").length}{translate("sidebar.active_threads_will_stop")}</p>}
        <p className="muted small">{translate("sidebar.files_in_the_project_working_and_shared")}</p>
      </ConfirmDialog>
    </aside>
  );
}
