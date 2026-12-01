import { AlarmClock, Archive, ArchiveRestore, CheckCheck, GitBranch, GitFork, GitPullRequest, Monitor, Pencil, ShieldCheck, Square, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Project, RunnerInfo, Thread } from "../../../packages/core/src/types.ts";
import { ExportDialog } from "./Backup.tsx";
import { Composer } from "./Composer.tsx";
import { ConfirmDialog } from "./Confirm.tsx";
import { MessageList } from "./Conversation.tsx";
import { editAgain } from "./drafts.ts";
import { MoreMenu } from './MoreMenu.tsx';
import { MoveThreadDialog } from "./MoveThread.tsx";
import { useNarrow } from "./panes.ts";
import { ReviewPanel } from "./Review.tsx";
import { Ago, IconButton, Progress, StatePill, parseChecklist } from "./ui.tsx";
import { type AdeState, type PageCommand } from "./useAde.ts";
type Send = (cmd: PageCommand) => void;

export function ThreadPane({ state, send, project, runner, thread, onSelect, onClose }: {
  state: AdeState;
  send: Send;
  project: Project;
  runner: RunnerInfo | null;
  thread: Thread;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const narrow = useNarrow();
  const cl = parseChecklist(thread.checklist);
  const [showSteps, setShowSteps] = useState(true);
  const [tab, setTab] = useState<"chat" | "review">("chat");
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [moving, setMoving] = useState(false), [exporting, setExporting] = useState(false);
  const [forkedAt, setForkedAt] = useState<{ at: number; text: string } | null>(null);
  const [title, setTitle] = useState(thread.title);
  // A fork asked for from one of the messages.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ parent: string; text: string }>).detail;
      if (d.parent === thread.id) setForkedAt({ at: Date.now(), text: d.text });
    };
    window.addEventListener("ade:forking", on);
    return () => window.removeEventListener("ade:forking", on);
  }, [thread.id]);
  // Open the fork once it arrives, with the message to say differently in its composer.
  useEffect(() => {
    if (!forkedAt) return;
    const fork = state.threads.find((t) => t.forkOf === thread.id && t.createdAt >= forkedAt.at - 60_000);
    if (!fork) return;
    setForkedAt(null);
    onSelect(fork.id);
    if (forkedAt.text) setTimeout(() => editAgain(fork.id, forkedAt.text), 50);
  }, [forkedAt, state.threads, thread.id, onSelect]);
  const commitRename = () => {
    setRenaming(false);
    if (title.trim() && title.trim() !== thread.title) send({ type: "renameThread", threadId: thread.id, title });
    else setTitle(thread.title);
  };
  return (
    <aside className="pane thread-pane">
      <header className="pane-head">
        <div className="pane-title">
          {renaming ? (
            <input
              className="title-input"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) commitRename();
                if (e.key === "Escape") (e.stopPropagation(), setTitle(thread.title), setRenaming(false));
              }}
            />
          ) : (
            <h2 onDoubleClick={narrow ? undefined : () => setRenaming(true)} title={narrow ? undefined : "두 번 클릭해 이름 바꾸기"}>{thread.title}</h2>
          )}
          <div className="pane-meta">
            <StatePill state={thread.state} />
            {thread.alwaysAllow && (
              <button className="muted small link-btn" title="이 스레드는 명령과 파일 변경을 묻지 않고 허용합니다. 누르면 다시 묻습니다." onClick={() => send({ type: "setAlwaysAllow", threadId: thread.id, on: false })}>
                <ShieldCheck size={12} /> 항상 허용 중 · 끄기
              </button>
            )}
            {thread.worktree && <span className="muted small"><GitBranch size={12} /> {thread.worktree.branch}</span>}
            <ContextMeter context={thread.context} />
            {thread.wake && (
              <button className="muted small link-btn" title={`메모: ${thread.wake.note}\n누르면 예약을 취소합니다.`} onClick={() => send({ type: "cancelWake", threadId: thread.id })}>
                <AlarmClock size={12} /> {new Date(thread.wake.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}에 깨어남 · 취소
              </button>
            )}
            {thread.pr && (
              <span className={`muted small ${thread.pr.failing?.length ? "pr-failing" : ""}`}>
                <GitPullRequest size={12} /> <a href={thread.pr.url} target="_blank" rel="noreferrer">PR #{thread.pr.url.split("/").pop()}</a>
                {thread.pr.state === "open" ? (thread.pr.failing?.length ? ` · CI 실패 ${thread.pr.failing.length}` : " · 지켜보는 중") : thread.pr.state === "merged" ? " · 병합됨" : " · 닫힘"}
                {thread.pr.state === "open" && <button className="link-btn" title="이 PR의 CI·리뷰로 스레드를 깨우지 않습니다." onClick={() => send({ type: "watchPr", threadId: thread.id, url: null })}> · 끄기</button>}
              </span>
            )}
            {state.hub && thread.runnerId && runner && <span className={`muted small ${runner.online ? "" : "off"}`} title="이 스레드를 실행하는 PC"><Monitor size={12} /> {runner.name}{runner.online ? "" : " (꺼짐)"}</span>}
            {thread.pendingMove && <button className="link-btn muted small" onClick={() => setMoving(true)}>작업 후 PC 이동 예약 중</button>}
            <span className="muted small"><Ago ts={thread.updatedAt} /></span>
          </div>
        </div>
        {thread.activeTurnId && (
          <IconButton label="중지" onClick={() => send({ type: "interrupt", threadId: thread.id })}><Square size={14} /></IconButton>
        )}
        {/* Also in the "…" menu, so a slim pane hides them and keeps room for the title. */}
        <span className="pane-extra">
        {thread.state !== "done" && !narrow && (
          <IconButton label="완료로 표시" onClick={() => send({ type: "setThreadState", threadId: thread.id, state: "done" })}><CheckCheck size={16} /></IconButton>
        )}
        {!narrow && <IconButton label="이름 바꾸기" onClick={() => setRenaming(true)}><Pencil size={15} /></IconButton>}
        {!narrow && <IconButton label={thread.archived ? "다시 열기" : "보관"} onClick={() => send({ type: "archiveThread", threadId: thread.id, archived: !thread.archived })}>
          {thread.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
        </IconButton>}
        {thread.kind === "worker" && !thread.activeTurnId && !narrow && (
          <IconButton label="갈래 만들기 (이 대화를 이어받는 새 스레드에서 다른 방법 시도)" onClick={() => (setForkedAt({ at: Date.now(), text: "" }), send({ type: "forkThread", threadId: thread.id }))}><GitFork size={15} /></IconButton>
        )}
        {!narrow && <IconButton label="스레드 삭제" onClick={() => setDeleting(true)}><Trash2 size={15} /></IconButton>}
        </span>
        <MoreMenu items={[
          ...(state.hub ? [{ label: "대화 내보내기", run: () => setExporting(true) }, { label: "다른 PC로 옮기기", run: () => setMoving(true) }] : []),
          { label: thread.pinnedAt ? "고정 해제" : "고정", run: () => send({ type: "pinThread", threadId: thread.id, pinned: !thread.pinnedAt }) },
          ...(thread.state !== "done" ? [{ label: "완료로 표시", run: () => send({ type: "setThreadState", threadId: thread.id, state: "done" }) }] : []),
          { label: "이름 바꾸기", run: () => setRenaming(true) },
          { label: thread.archived ? "다시 열기" : "보관", run: () => send({ type: "archiveThread", threadId: thread.id, archived: !thread.archived }) },
          ...(!thread.activeTurnId ? [{ label: "갈래 만들기", run: () => { setForkedAt({ at: Date.now(), text: "" }); send({ type: "forkThread", threadId: thread.id }); } }] : []),
          { label: "스레드 삭제", run: () => setDeleting(true) },
        ]} />
        <IconButton label="스레드 닫기" shortcut="Esc" onClick={onClose}><X size={16} /></IconButton>
        <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={`"${thread.title}" 스레드를 지울까요?`} confirm="스레드 지우기" onConfirm={() => (send({ type: "deleteThread", threadId: thread.id }), onClose())}>
          <p>이 스레드의 대화와 결과물 목록이 ADE에서 사라집니다. 되돌릴 수 없습니다.{thread.activeTurnId ? " 지금 하던 작업도 멈춥니다." : ""}</p>
          <p className="muted small">목록에서 내리려면 "보관"을 누르세요. PC에 만든 파일과 작업 폴더는 그대로 남습니다.</p>
        </ConfirmDialog>
      </header>
      <div className="tabs">
        <button className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>대화</button>
        <button className={tab === "review" ? "on" : ""} onClick={() => setTab("review")}>{thread.worktree ? "변경 사항" : "결과물"}</button>
      </div>
      {tab === "review" && <ReviewPanel thread={thread} review={state.reviews[thread.id]} send={send} />}
      {tab === "chat" && cl.steps.length > 0 && (
        <div className="steps">
          <button className="steps-head" onClick={() => setShowSteps(!showSteps)}>
            <span>{cl.header ?? "진행 상황"}</span>
            <span className="muted small">{cl.done}/{cl.steps.length}</span>
            <Progress done={cl.done} total={cl.steps.length} />
          </button>
          {showSteps && (
            <ul className="steps-list">
              {cl.steps.map((s, i) => (
                <li key={i} className={s.mark === "✓" ? "done" : s.mark === "✱" ? "doing" : ""}>
                  <span className="step-mark">{s.mark === "✓" ? "✓" : s.mark === "✱" ? <span className="spinner" /> : "○"}</span>
                  {s.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {tab === "chat" && <MessageList state={state} send={send} thread={thread} onSelect={onSelect} openId={null} />}
      <Composer savedPrompts={state.savedPrompts} online={!!runner?.online} thread={thread} project={project} models={runner?.models ?? []} codexDefaults={runner?.codexDefaults} send={send} />
      {moving && <MoveThreadDialog thread={thread} project={project} state={state} send={send} onClose={() => setMoving(false)} />}
      {exporting && <ExportDialog thread={thread} onClose={() => setExporting(false)} />}
    </aside>
  );
}

/** How much of the model's context the thread uses, and whether Codex has had to compact it. */
function ContextMeter({ context }: { context: Thread["context"] }) {
  if (!context?.window || !context.used) return context?.compactions ? <span className="muted small">자동 요약 {context.compactions}번</span> : null;
  const pct = Math.min(100, Math.round((context.used / context.window) * 100));
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  return (
    <span className={`context-meter muted small ${pct >= 80 ? "high" : ""}`} title={`컨텍스트 ${k(context.used)} / ${k(context.window)} 토큰${context.compactions ? ` · 자동 요약 ${context.compactions}번` : ""}. 가득 차면 Codex가 앞부분을 요약합니다.`}>
      <span className="context-bar"><span style={{ width: `${pct}%` }} /></span>
      컨텍스트 {pct}%{context.compactions ? ` · 요약 ${context.compactions}번` : ""}
    </span>
  );
}
