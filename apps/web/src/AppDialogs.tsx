import { engineDefaults, modelsFor } from "./engine.ts";
import {MoreMenu} from "./MoreMenu.tsx";
import { t as translate } from "./i18n/index.ts";
import { useEffect, useRef, useState } from "react";
import { RestoreDialog } from "./Backup.tsx";
import { Onboarding } from "./Onboarding.tsx";
import { setDraft } from "./drafts.ts";
import { Downloads } from "./Downloads.tsx";
import { AppSettingsDialog } from "./AppSettings.tsx";
import { CommandPalette } from './CommandPalette.tsx';
import { Composer } from "./Composer.tsx";
import { MessageList } from "./Conversation.tsx";
import { DiagnosticsDialog } from "./Diagnostics.tsx";
import { LibraryDialog } from "./Library.tsx";
import { McpDialog } from "./Mcp.tsx";
import { MemoryDialog } from "./MemoryDialog.tsx";
import { NewProjectDialog, projectLocation } from "./NewProject.tsx";
import { FilePopup, openFile } from "./Outputs.tsx";
import { ProjectSettingsDialog } from './ProjectSettings.tsx';
import { ShareSheet } from "./ShareSheet.tsx";
import { StatusBoard } from "./StatusBoard.tsx";
import { ErrorBoundary, StateDot } from "./ui.tsx";
import { runnerOf } from "./useYouhaness.ts";
import type { AppWorkspace } from './useAppWorkspace.ts';
type Props = Pick<AppWorkspace,
  | 'state'
  | 'send'
  | 'setChatId'
  | 'setOpenId'
  | 'palette'
  | 'setPalette'
  | 'creating'
  | 'setCreating'
  | 'settings'
  | 'setSettings'
  | 'memory'
  | 'setMemory'
  | 'library'
  | 'setLibrary'
  | 'diagFor'
  | 'setDiagFor'
  | 'mcp'
  | 'setMcp'
  | 'appSettings'
  | 'setAppSettings'
  | 'settingsSection'
  | 'setSettingsSection'
  | 'board'
  | 'setBoard'
  | 'share'
  | 'shareOpen'
  | 'setShareOpen'
  | 'setIncoming'
  | 'chat'
  | 'project'
  | 'runner'
  | 'models'
  | 'setPhone'
  | 'select'
  | 'file'
  | 'fileThread'
>;

export function AppDialogs({ workspace }: { workspace: Props }) {
  const {
    state,
    send,
    setChatId,
    setOpenId,
    palette,
    setPalette,
    creating,
    setCreating,
    settings,
    setSettings,
    memory,
    setMemory,
    library,
    setLibrary,
    diagFor,
    setDiagFor,
    mcp,
    setMcp,
    appSettings,
    setAppSettings,
    settingsSection,
    setSettingsSection,
    board,
    setBoard,
    share,
    shareOpen,
    setShareOpen,
    setIncoming,
    chat,
    project,
    runner,
    models,
    setPhone,
    select,
    file,
    fileThread,
  } = workspace;
  const [onboarding, setOnboarding] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const initialGuide = useRef(false);
  useEffect(() => {
    if (!state.connected || !state.preferences || initialGuide.current) return;
    initialGuide.current = true;
    if (!state.projects.length && !state.preferences.onboardingDone) setOnboarding(true);
  }, [state.connected, state.preferences, state.projects.length]);
  const finishGuide = () => {
    send({ type: "finishOnboarding" });
    setOnboarding(false);
  };
  return (
    <>
      {onboarding && <Onboarding state={state} send={send} restore={() => setRestoring(true)} finish={finishGuide} openProject={(id) => {
        setDraft(id, translate("onboarding.example"));
        setChatId(id);
        setOpenId(null);
        setPhone("chat");
      }} />}
      {restoring && <RestoreDialog onClose={() => setRestoring(false)} onRestore={finishGuide} />}
      <StatusBoard open={board} onOpenChange={setBoard} state={state} send={send} onSelect={select} />
      <CommandPalette onBoard={() => setBoard(true)} open={palette} onOpenChange={setPalette} state={state} send={send} onSelect={select} onNew={() => setCreating(true)} onSettings={(section) => { setSettingsSection(section); setAppSettings(true); }} onOnboarding={() => setOnboarding(true)} />
      <NewProjectDialog open={creating} onOpenChange={setCreating} state={state} defaultRunner={runner?.id} send={send} />
      <McpDialog open={mcp} onOpenChange={setMcp} state={state} send={send} />
      <Downloads />
      <AppSettingsDialog state={state} send={send} open={appSettings} section={settingsSection} onOpenChange={(v) => { setAppSettings(v); if (!v) setSettingsSection(undefined); }} onDiagnose={() => (setAppSettings(false), setSettingsSection(undefined), setDiagFor(state.runners[0]?.id ?? "local"))} onOnboarding={() => { setAppSettings(false); setOnboarding(true); }} />
      <DiagnosticsDialog runnerId={diagFor} report={diagFor ? state.diagnostics[diagFor] : undefined} onClose={() => setDiagFor(null)} send={send} />
      <ShareSheet share={shareOpen ? share : null} projects={state.projects} onClose={() => setShareOpen(false)} onPick={(target) => {
        if (!share) return;
        setIncoming({ projectId: target.id, draft: share });
        setChatId(target.coordinatorThreadId);
        setPhone("chat");
        setOpenId(null);
        openFile(null);
        setShareOpen(false);
      }} />
      {project && <MemoryDialog key={`m-${project.id}`} open={memory} onOpenChange={setMemory} project={project} files={state.memory[project.id]} send={send} />}
      {file && (
        <FilePopup state={state} send={send} file={file} reloadKey={fileThread ? (fileThread.activeTurnId ?? "idle") : undefined} side={fileThread && project && (
          <ErrorBoundary key={fileThread.id} label={translate("appDialogs.file_chat")}>
            <div className="viewer-side-head">
              {fileThread.kind === "worker" && <MoreMenu items={[
                { label: translate("appDialogs.open_thread"), run: () => select(fileThread.id) },
                {
                  label: translate(fileThread.pinnedAt ? "threadContext.unpin" : "threadContext.pin"),
                  run: () => send({ type: "pinThread", threadId: fileThread.id, pinned: !fileThread.pinnedAt }),
                },
                {
                  label: translate("threadPane.rename"),
                  // The file popup has no room for an inline title field; the browser's own prompt asks for the new name.
                  run: () => {
                    const title = window.prompt(translate("threadPane.rename"), fileThread.title)?.trim();
                    if (title) send({ type: "renameThread", threadId: fileThread.id, title });
                  },
                },
                ...(!fileThread.activeTurnId && fileThread.state !== "done"
                  ? [{ label: translate("threadPane.mark_as_done"), run: () => send({ type: "setThreadState", threadId: fileThread.id, state: "done" }) }]
                  : []),
              ]} />}
                {fileThread.kind === "worker" ? (
                <button className="link ellipsis" onClick={() => select(fileThread.id)} title={translate("appDialogs.open_thread")}><StateDot thread={fileThread} /> {fileThread.title}</button>
              ) : <b>{translate("appDialogs.coordinator")}</b>}
            </div>
            <MessageList state={state} send={send} thread={fileThread} onSelect={select} openId={null} />
            <Composer
              savedPrompts={state.savedPrompts}
              online={!!runnerOf(state, project, fileThread)?.online}
              thread={fileThread}
              project={project}
              models={modelsFor(project, runnerOf(state, project, fileThread))}
              codexDefaults={engineDefaults(project, runnerOf(state, project, fileThread), fileThread.kind)}
              send={send}
              placeholder={translate("appDialogs.ask_about_this_file")}
              context={translate("appDialogs.viewing_file", { value: file.path ?? file.name })}
            />
          </ErrorBoundary>
        )} />
      )}
      {project && <LibraryDialog key={`lib-${project.id}`} open={library} onOpenChange={setLibrary} project={project} state={state} send={send} />}
      {project && <ProjectSettingsDialog key={project.id} open={settings} onOpenChange={setSettings} project={project} location={projectLocation(project, state.runners)} models={models} mcp={state.mcp?.servers.map((s) => s.name) ?? null} send={send} />}
</>
  );
}
