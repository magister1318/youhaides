import { AppSettingsDialog } from "./AppSettings.tsx";
import { ExportDialog } from "./Backup.tsx";
import { CommandPalette } from './CommandPalette.tsx';
import { Composer } from "./Composer.tsx";
import { MessageList } from "./Conversation.tsx";
import { DiagnosticsDialog } from "./Diagnostics.tsx";
import { Downloads } from "./Downloads.tsx";
import { LibraryDialog } from "./Library.tsx";
import { McpDialog } from "./Mcp.tsx";
import { MemoryDialog } from "./MemoryDialog.tsx";
import { MoveThreadDialog } from "./MoveThread.tsx";
import { NewProjectDialog, projectLocation } from "./NewProject.tsx";
import { DigestDialog } from "./NotificationSettings.tsx";
import { FilePopup, openFile } from "./Outputs.tsx";
import { ProjectSettingsDialog } from './ProjectSettings.tsx';
import { RunnersDialog } from "./Runners.tsx";
import { ShareSheet } from "./ShareSheet.tsx";
import { StatusBoard } from "./StatusBoard.tsx";
import { ErrorBoundary, StateDot } from "./ui.tsx";
import { runnerOf } from "./useAde.ts";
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
  | 'pcs'
  | 'setPcs'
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
  | 'digest'
  | 'setDigest'
  | 'chatMove'
  | 'setChatMove'
  | 'chatExport'
  | 'setChatExport'
  | 'share'
  | 'shareOpen'
  | 'setShareOpen'
  | 'setIncoming'
  | 'chat'
  | 'project'
  | 'runner'
  | 'models'
  | 'setPhone'
  | 'latest'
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
    pcs,
    setPcs,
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
    digest,
    setDigest,
    chatMove,
    setChatMove,
    chatExport,
    setChatExport,
    share,
    shareOpen,
    setShareOpen,
    setIncoming,
    chat,
    project,
    runner,
    models,
    setPhone,
    latest,
    select,
    file,
    fileThread,
  } = workspace;
  return (
    <>
      <StatusBoard open={board} onOpenChange={setBoard} state={state} send={send} onSelect={select} />
      {digest && <DigestDialog onClose={() => setDigest(false)} onThread={select} />}
      {chatExport && chat && <ExportDialog thread={chat} onClose={() => setChatExport(false)} />}
      {chatMove && chat && project && <MoveThreadDialog thread={chat} project={project} state={state} send={send} onClose={() => setChatMove(false)} />}
      <CommandPalette onBoard={() => setBoard(true)} open={palette} onOpenChange={setPalette} state={state} send={send} onSelect={select} onNew={() => setCreating(true)} onSettings={(section) => { setSettingsSection(section); setAppSettings(true); }} />
      <NewProjectDialog open={creating} onOpenChange={setCreating} state={state} defaultRunner={runner?.id} send={send} />
      <McpDialog open={mcp} onOpenChange={setMcp} state={state} send={send} />
      <AppSettingsDialog state={state} send={send} open={appSettings} section={settingsSection} onOpenChange={(v) => { setAppSettings(v); if (!v) setSettingsSection(undefined); }} onDiagnose={() => (setAppSettings(false), setSettingsSection(undefined), setDiagFor(state.runners[0]?.id ?? (state.hub ? "hub" : "local")))} />
      <DiagnosticsDialog runnerId={diagFor} report={diagFor ? state.diagnostics[diagFor] : undefined} onClose={() => setDiagFor(null)} send={send} />
      <Downloads />
      <ShareSheet share={shareOpen ? share : null} projects={state.projects} onClose={() => setShareOpen(false)} onPick={(target) => {
        if (!share) return;
        setIncoming({ projectId: target.id, draft: share });
        setChatId(target.coordinatorThreadId);
        setPhone("chat");
        setOpenId(null);
        openFile(null);
        setShareOpen(false);
      }} />
      {state.hub && <RunnersDialog open={pcs} onOpenChange={setPcs} runners={state.runners} projects={state.projects} latest={latest} send={send} onDiagnose={(id) => (setPcs(false), setDiagFor(id))} />}
      {project && <MemoryDialog key={`m-${project.id}`} open={memory} onOpenChange={setMemory} project={project} files={state.memory[project.id]} send={send} />}
      {file && (
        <FilePopup state={state} send={send} file={file} reloadKey={fileThread ? (fileThread.activeTurnId ?? "idle") : undefined} side={fileThread && project && (
          <ErrorBoundary key={fileThread.id} label="파일 대화">
            <div className="viewer-side-head">
              {fileThread.kind === "worker" ? (
                <button className="link ellipsis" onClick={() => select(fileThread.id)} title="스레드 열기"><StateDot state={fileThread.state} /> {fileThread.title}</button>
              ) : <b>코디네이터</b>}
            </div>
            <MessageList state={state} send={send} thread={fileThread} onSelect={select} openId={null} />
            <Composer
              savedPrompts={state.savedPrompts}
              online={!!runnerOf(state, project, fileThread)?.online}
              thread={fileThread}
              project={project}
              models={runnerOf(state, project, fileThread)?.models ?? []}
              codexDefaults={runnerOf(state, project, fileThread)?.codexDefaults}
              send={send}
              placeholder="이 파일에 대해 말하기"
              context={`(보고 있는 파일: ${file.path ?? file.name})`}
            />
          </ErrorBoundary>
        )} />
      )}
      {project && <LibraryDialog key={`lib-${project.id}`} open={library} onOpenChange={setLibrary} project={project} state={state} send={send} />}
      {project && <ProjectSettingsDialog key={project.id} open={settings} onOpenChange={setSettings} project={project} location={projectLocation(project, state.runners)} models={models} mcp={state.mcp?.servers.map((s) => s.name) ?? null} send={send} />}
</>
  );
}
