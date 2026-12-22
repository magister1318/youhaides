import { engineDefaults } from "./engine.ts";
import { useEffect, useMemo } from "react";
import { selectLanguage, useLocale, t as translate } from "./i18n/index.ts";
import * as Tooltip from "@radix-ui/react-tooltip";
import { FolderPlus, X } from "lucide-react";
import { AppDialogs } from './AppDialogs.tsx';
import { AppHeader } from './AppHeader.tsx';
import { Composer } from "./Composer.tsx";
import { MessageList } from "./Conversation.tsx";
import { Inbox } from "./Inbox.tsx";
import { ScheduleManager } from "./ScheduleManager.tsx";
import { loadShare, removeShare } from "./share.ts";
import { Sidebar } from './Sidebar.tsx';
import { ThreadList } from './ThreadList.tsx';
import { ThreadPane } from './ThreadPane.tsx';
import { ErrorBoundary, WaitingThreads } from "./ui.tsx";
import { waitingThreads } from "./workspaceLogic.ts";
import { runnerOf } from "./useYouhaness.ts";
import { useAppWorkspace } from './useAppWorkspace.ts';
export function App() {
  const workspace = useAppWorkspace();
  const locale = useLocale();
  const language = workspace.state.preferences?.language ?? "system";
  useEffect(() => { selectLanguage(language); }, [language]);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const {
    state,
    send,
    clearError,
    setOpenId,
    setPalette,
    setCreating,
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
    select,
    replies,
    workers,
    rightSide,
    showLeft,
    showRight,
    showCenter,
    cols,
  } = workspace;
  const waiting = useMemo(() => waitingThreads(state), [state.approvals, state.decisions]);
  return (
    <WaitingThreads.Provider value={waiting}><Tooltip.Provider delayDuration={400}>
      <div className={`app ${narrow ? "narrow" : ""}`} style={{ gridTemplateColumns: cols }}>
        {/* Outside the panes, so a notice shows on a phone's menu screen and over dialogs too. */}
        {state.notice && (
          <div className="toast info" role="button" tabIndex={0} onClick={clearError} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") clearError(); }}>
            {state.notice}
          </div>
        )}
        {showLeft && (
          <>
            <Sidebar state={state} send={send} runner={runner} onMcp={() => setMcp(true)} onSettings={() => setAppSettings(true)} onBoard={() => setBoard(true)} activeProject={project?.id ?? null} onSelect={select} onNew={() => setCreating(true)} onSearch={() => setPalette(true)} onCollapse={() => (narrow ? setPhone("chat") : panes.toggle("leftOpen", false))} />
            {!narrow && <div className="resizer" onPointerDown={panes.startDrag("left", showRight ? panes[rightSide] : 0)} onDoubleClick={panes.reset} />}
          </>
        )}

        {showCenter && (
        <main className="center">
          <AppHeader workspace={workspace} />
          {!state.connected && <div className="banner">{translate("app.connecting_to_youhaness_on_this_pc")}</div>}
          {shareError && <div className="banner">{shareError}</div>}
          {share && !shareOpen && !incoming && <button className="btn share-reminder" onClick={() => setShareOpen(true)}>{translate("app.open_shared_content")}{share.files.length ? translate("app.files", { length: share.files.length }) : ""}</button>}
          {chat && project ? (
            <ErrorBoundary key={chat.id} label={translate("app.project_chat")}>
              <Inbox state={state} send={send} project={project} onSelect={select} openRequest={inboxRequest} />
              <MessageList state={state} send={send} thread={chat} onSelect={select} openId={open?.id ?? null} />
              <Composer savedPrompts={state.savedPrompts} online={!!runner?.online} key={chat.id} thread={chat} project={project} models={models} codexDefaults={engineDefaults(project, runner, "coordinator")} send={send} shared={incoming?.projectId === project.id ? incoming.draft : undefined} onShared={(id) => {
                setIncoming(null);
                setShare(null);
                void removeShare(id).then(() => loadShare()).then((next) => { if (next) { setShare(next); setShareOpen(true); } }).catch(() => setShareError(translate("app.could_not_clear_the_shared_content_inbox")));
              }} />
            </ErrorBoundary>
          ) : (
            <div className="welcome">
              <img className="empty-mark" src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />
              <h2>{translate("app.welcome_to_youhaness")}</h2>
              <p>{translate("app.create_a_project_and_the_coordinator_will")}</p>
              <button className="btn primary" disabled={!state.connected} onClick={() => setCreating(true)}>
                <FolderPlus size={15} />{translate("app.new_project")}{" "}</button>
            </div>
          )}
        </main>
        )}

        {showRight && project && (
          <>
            {!narrow && <div className="resizer" onPointerDown={panes.startDrag(rightSide, panes.leftOpen ? panes.left : 0)} onDoubleClick={panes.reset} />}
            <ErrorBoundary key={open?.id ?? "list"} label={translate("app.right_pane")}>
              {open ? (
                <ThreadPane onContext={kind=>kind==="memory"?workspace.setMemory(true):kind==="settings"?workspace.setSettings(true):workspace.setLibrary(true)} state={state} send={send} project={project} runner={runnerOf(state, project, open)} thread={open} confirmAt={workspace.confirmed?.id === open.id ? workspace.confirmed.at : undefined} onSelect={select} onClose={() => {setOpenId(null);if(narrow)setPhone("list")}} />
              ) : (
                <ThreadList projectId={project.id} key={project.id}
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
      {state.error && <div className="feature-error" role="alert"><span>{state.error}</span><button className="icon-btn" aria-label={translate("app.dismiss_notification")} onClick={clearError}><X size={18} /></button></div>}
      <AppDialogs workspace={workspace} />
      <ScheduleManager state={state} send={send} onSelect={select} />
    </Tooltip.Provider></WaitingThreads.Provider>
  );
}
