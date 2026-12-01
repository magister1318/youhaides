import * as Tooltip from "@radix-ui/react-tooltip";
import { FolderPlus, X } from "lucide-react";
import { AppDialogs } from './AppDialogs.tsx';
import { AppHeader } from './AppHeader.tsx';
import { Composer } from "./Composer.tsx";
import { MessageList } from "./Conversation.tsx";
import { Inbox } from "./Inbox.tsx";
import { loadShare, removeShare } from "./share.ts";
import { Sidebar } from './Sidebar.tsx';
import { ThreadList } from './ThreadList.tsx';
import { ThreadPane } from './ThreadPane.tsx';
import { ErrorBoundary } from "./ui.tsx";
import { isCloud, runnerOf } from "./useAde.ts";
import { useAppWorkspace } from './useAppWorkspace.ts';
export function App({ onUnauthorized }: { onUnauthorized?: () => void }) {
  const workspace = useAppWorkspace(onUnauthorized);
  const {
    state,
    send,
    clearError,
    setOpenId,
    setPalette,
    setCreating,
    setPcs,
    setMcp,
    setAppSettings,
    setBoard,
    share,
    setShare,
    shareOpen,
    setShareOpen,
    incoming,
    setIncoming,
    shareError,
    setShareError,
    inboxRequest,
    chat,
    project,
    open,
    runner,
    models,
    panes,
    narrow,
    setPhone,
    latest,
    select,
    replies,
    workers,
    rightSide,
    showLeft,
    showRight,
    showCenter,
    cols,
  } = workspace;
  return (
    <Tooltip.Provider delayDuration={400}>
      <div className={`app ${narrow ? "narrow" : ""}`} style={{ gridTemplateColumns: cols }}>
        {/* Outside the panes, so a notice shows on a phone's menu screen and over dialogs too. */}
        {state.notice && (
          <div className="toast info" role="button" tabIndex={0} onClick={clearError} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") clearError(); }}>
            {state.notice}
          </div>
        )}
        {showLeft && (
          <>
            <Sidebar state={state} send={send} runner={runner} latest={latest} onManagePcs={() => setPcs(true)} onMcp={() => setMcp(true)} onSettings={() => setAppSettings(true)} onBoard={() => setBoard(true)} activeProject={project?.id ?? null} onSelect={select} onNew={() => setCreating(true)} onSearch={() => setPalette(true)} onCollapse={() => (narrow ? setPhone("chat") : panes.toggle("leftOpen", false))} />
            {!narrow && <div className="resizer" onPointerDown={panes.startDrag("left", showRight ? panes[rightSide] : 0)} onDoubleClick={panes.reset} />}
          </>
        )}

        {showCenter && (
        <main className="center">
          <AppHeader workspace={workspace} />
          {!state.connected && <div className="banner">{state.hub ? "ADE 허브에 다시 연결하는 중입니다…" : "ADE core에 연결하는 중입니다… (npm run dev 확인)"}</div>}
          {shareError && <div className="banner">{shareError}</div>}
          {share && !shareOpen && !incoming && <button className="btn share-reminder" onClick={() => setShareOpen(true)}>공유한 내용 열기{share.files.length ? ` · 파일 ${share.files.length}개` : ""}</button>}
          {state.connected && state.hub && project && (isCloud(project) ? !state.runners.some((r) => r.online) : runner && !runner.online) && (
            <div className="banner">
              {isCloud(project) ? "켜져 있는 PC가 없습니다. 보낸 메시지는 PC가 하나라도 연결되면 전달됩니다." : `${runner!.name}이(가) 꺼져 있습니다. 보낸 메시지는 PC가 연결되면 전달됩니다.`}
            </div>
          )}
          {chat && project ? (
            <ErrorBoundary key={chat.id} label="프로젝트 채팅 화면">
              <Inbox state={state} send={send} project={project} onSelect={select} openRequest={inboxRequest} />
              <MessageList state={state} send={send} thread={chat} onSelect={select} openId={open?.id ?? null} />
              <Composer savedPrompts={state.savedPrompts} online={!!runner?.online} key={chat.id} thread={chat} project={project} models={models} codexDefaults={runner?.codexDefaults} send={send} shared={incoming?.projectId === project.id ? incoming.draft : undefined} onShared={(id) => {
                setIncoming(null);
                setShare(null);
                void removeShare(id).then(() => loadShare()).then((next) => { if (next) { setShare(next); setShareOpen(true); } }).catch(() => setShareError("공유한 내용의 보관함을 정리하지 못했습니다."));
              }} />
            </ErrorBoundary>
          ) : (
            <div className="welcome">
              <img className="empty-mark" src="/logo.svg" alt="" />
              <h2>ADE에 오신 것을 환영합니다</h2>
              <p>프로젝트를 만들면 코디네이터가 일을 스레드로 나눠 Codex로 진행합니다.</p>
              {state.hub && state.runners.length === 0 ? (
                <button className="btn primary" onClick={() => setPcs(true)}>
                  <FolderPlus size={15} /> 먼저 PC 연결하기
                </button>
              ) : (
                <button className="btn primary" onClick={() => setCreating(true)}>
                  <FolderPlus size={15} /> 새 프로젝트
                </button>
              )}
            </div>
          )}
        </main>
        )}

        {showRight && project && (
          <>
            {!narrow && <div className="resizer" onPointerDown={panes.startDrag(rightSide, panes.leftOpen ? panes.left : 0)} onDoubleClick={panes.reset} />}
            <ErrorBoundary key={open?.id ?? "list"} label="오른쪽 창">
              {open ? (
                <ThreadPane state={state} send={send} project={project} runner={runnerOf(state, project, open)} thread={open} onSelect={select} onClose={() => setOpenId(null)} />
              ) : (
                <ThreadList
                  send={send}
                  replies={replies}
                  workers={workers}
                  archived={state.threads.filter((t) => t.projectId === project.id && t.kind === "worker" && t.archived)}
                  onSelect={select}
                  onClose={() => (narrow ? setPhone("chat") : panes.toggle("rightOpen", false))}
                />
              )}
            </ErrorBoundary>
          </>
        )}
      </div>
      {state.error && <div className="feature-error" role="alert"><span>{state.error}</span><button className="icon-btn" aria-label="알림 닫기" onClick={clearError}><X size={18} /></button></div>}
      <AppDialogs workspace={workspace} />
    </Tooltip.Provider>
  );
}
