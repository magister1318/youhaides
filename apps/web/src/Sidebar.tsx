import { Bell, FolderPlus, ListTree, PanelLeftClose, Pin, PinOff, Plug, Search, Settings, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { Project, RunnerInfo } from "../../../packages/core/src/types.ts";
import { ConfirmDialog } from "./Confirm.tsx";
import { waitingIn } from "./Inbox.tsx";
import { useNotificationPermission } from "./notify.ts";
import { RunnerAccount } from "./Runners.tsx";
import { IconButton } from "./ui.tsx";
import { type AdeState, type PageCommand } from "./useAde.ts";

type Send = (cmd: PageCommand) => void;

export function Sidebar({ state, send, runner, latest, onManagePcs, onMcp, onSettings, onBoard, activeProject, onSelect, onNew, onSearch, onCollapse }: {
  state: AdeState;
  send: Send;
  runner: RunnerInfo | null;
  latest: string | null;
  onManagePcs: () => void;
  onMcp: () => void;
  onSettings: () => void;
  onBoard: () => void;
  activeProject: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSearch: () => void;
  onCollapse: () => void;
}) {
  const notif = useNotificationPermission();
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
          <img className="logo" src="/logo.svg" alt="" /> ADE <span className="brand-sub">for Codex</span>
        </div>
        <IconButton label="사이드바 접기" shortcut="Ctrl B" onClick={onCollapse}>
          <PanelLeftClose size={17} />
        </IconButton>
      </div>

      <div className="sidebar-actions">
        <button className="side-btn" onClick={onNew}>
          <FolderPlus size={16} /> 새 프로젝트
        </button>
        <button className="side-btn" onClick={onSearch}>
          <Search size={16} /> 찾기 <kbd>Ctrl K</kbd>
        </button>
        <button className="side-btn" onClick={onBoard}><ListTree size={16} /> 상태 보드</button>
        <button className="side-btn" onClick={onMcp}>
          <Plug size={16} /> MCP 서버
        </button>
        <button className="side-btn" onClick={onSettings}>
          <Settings size={16} /> 설정
        </button>
      </div>

      <div className="side-label">프로젝트</div>
      <nav className="projects">
        {state.projects.length === 0 && <div className="muted small pad">아직 프로젝트가 없습니다.</div>}
        {projects.map((p) => {
          // Threads live in the project chat and the right pane, not here.
          const working = state.threads.filter((t) => t.projectId === p.id && t.kind === "worker" && t.state === "working").length;
          const waiting = waitingIn(state, p.id).length;
          return (
            <div
              key={p.id}
              className={`project-item ${activeProject === p.id ? "active" : ""} ${dropOn === p.id && dragging !== p.id ? "drop-on" : ""} ${dragging === p.id ? "dragging" : ""}`}
              draggable
              title="끌어서 순서 바꾸기"
              onDragStart={(e) => (e.dataTransfer.setData("text/plain", p.name), (e.dataTransfer.effectAllowed = "move"), setDragging(p.id))}
              onDragEnd={() => (setDragging(null), setDropOn(null))}
              onDragOver={(e) => dragging && (e.preventDefault(), setDropOn(p.id))}
              onDragLeave={() => setDropOn((d) => (d === p.id ? null : d))}
              onDrop={(e) => (e.preventDefault(), drop(p.id), setDragging(null), setDropOn(null))}
            >
              <button className="project-btn" onClick={() => onSelect(p.coordinatorThreadId)}>
                <span className="project-name">{p.name}</span>
                {waiting > 0 && <span className="count waiting" title={`확인이 필요한 일 ${waiting}개`}>{waiting}</span>}
                {working > 0 && <span className={`count ${waiting ? "next" : ""}`} title={`작업 중인 스레드 ${working}개`}>{working}</span>}
              </button>
              {p.pinned && <Pin size={12} className="pinned-mark" aria-label="고정됨" />}
              <button className="hover-btn" title={p.pinned ? "고정 풀기" : "맨 위에 고정"} onClick={() => send({ type: "updateProject", projectId: p.id, pinned: !p.pinned })}>
                {p.pinned ? <PinOff size={14} /> : <Pin size={14} />}
              </button>
              <button className="hover-btn" title="프로젝트 삭제" onClick={() => setDeleting(p)}>
                <Trash2 size={14} />
              </button>
            </div>
          );
        })}
      </nav>

      {notif.supported && notif.permission === "default" && (
        <button className="side-btn notice" onClick={notif.ask}>
          <Bell size={16} /> 데스크탑 알림 켜기
        </button>
      )}
      <RunnerAccount runner={runner} hub={!!state.hub} latest={latest} onManage={onManagePcs} send={send} />
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title={`"${deleting?.name ?? ""}" 프로젝트를 지울까요?`}
        confirm="프로젝트 지우기"
        onConfirm={() => deleting && send({ type: "deleteProject", projectId: deleting.id })}
      >
        <p>코디네이터 대화와 스레드 {deletingThreads.length}개의 대화, 결과물 목록이 ADE에서 사라집니다. 되돌릴 수 없습니다.</p>
        {deletingThreads.some((t) => t.state === "working") && <p className="warn-text">작업 중인 스레드 {deletingThreads.filter((t) => t.state === "working").length}개는 멈춥니다.</p>}
        <p className="muted small">PC에 있는 프로젝트 폴더, 작업 폴더, 공용 폴더의 파일은 그대로 남습니다.</p>
      </ConfirmDialog>
    </aside>
  );
}
