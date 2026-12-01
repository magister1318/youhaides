import { formatDate, t as translate } from "./i18n/index.ts";
import { AlarmClock, Archive, ArchiveRestore, CheckCheck, GitBranch, GitFork, GitPullRequest, Pencil, ShieldCheck, Square, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Project, RunnerInfo, Thread } from "../../../packages/core/src/types.ts";
import { Composer } from "./Composer.tsx";
import { ConfirmDialog } from "./Confirm.tsx";
import { MessageList } from "./Conversation.tsx";
import { editAgain } from "./drafts.ts";
import { ExportDialog } from "./Backup.tsx";
import { MoreMenu } from './MoreMenu.tsx';
import { useNarrow } from "./panes.ts";
import { ReviewPanel } from "./Review.tsx";
import { Ago, IconButton, Progress, StatePill, parseChecklist } from "./ui.tsx";
import { type YouhanessState, type PageCommand } from "./useYouhaness.ts";
type Send = (cmd: PageCommand) => void;

export function ThreadPane({ state, send, project, runner, thread, onSelect, onClose }: {
  state: YouhanessState;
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
  const [exporting, setExporting] = useState(false);
  const [tab, setTab] = useState<"chat" | "review">("chat");
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [forkedAt, setForkedAt] = useState<{ at: number; text: string } | null>(null);
  const [title, setTitle] = useState(thread.title);
  // A fork asked for from one of the messages.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ parent: string; text: string }>).detail;
      if (d.parent === thread.id) setForkedAt({ at: Date.now(), text: d.text });
    };
    window.addEventListener("youhaness:forking", on);
    return () => window.removeEventListener("youhaness:forking", on);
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
            <h2 onDoubleClick={narrow ? undefined : () => setRenaming(true)} title={narrow ? undefined : translate("threadPane.double_click_to_rename")}>{thread.title}</h2>
          )}
          <div className="pane-meta">
            <StatePill state={thread.state} />
            {thread.alwaysAllow && (
              <button className="muted small link-btn" title={translate("threadPane.this_thread_can_run_commands_and_change")} onClick={() => send({ type: "setAlwaysAllow", threadId: thread.id, on: false })}>
                <ShieldCheck size={12} />{translate("threadPane.always_allowed_turn_off")}{" "}</button>
            )}
            {thread.worktree && <span className="muted small"><GitBranch size={12} /> {thread.worktree.branch}</span>}
            <ContextMeter context={thread.context} />
            {thread.wake && (
              <button className="muted small link-btn" title={translate("threadPane.note_click_to_cancel_the_schedule", { note: thread.wake.note })} onClick={() => send({ type: "cancelWake", threadId: thread.id })}>
                <AlarmClock size={12} /> {formatDate(thread.wake.at, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}{translate("threadPane.wake_scheduled_cancel")}{" "}</button>
            )}
            {thread.pr && (
              <span className={`muted small ${thread.pr.failing?.length ? "pr-failing" : ""}`}>
                <GitPullRequest size={12} /> <a href={thread.pr.url} target="_blank" rel="noreferrer">PR #{thread.pr.url.split("/").pop()}</a>
                {thread.pr.state === "open" ? (thread.pr.failing?.length ? translate("threadPane.ci_failures", { length: thread.pr.failing.length }) : translate("threadPane.watching")) : thread.pr.state === "merged" ? translate("threadPane.merged") : translate("threadPane.closed")}
                {thread.pr.state === "open" && <button className="link-btn" title={translate("threadPane.stop_waking_the_thread_for_ci_and")} onClick={() => send({ type: "watchPr", threadId: thread.id, url: null })}>{translate("threadPane.turn_off")}</button>}
              </span>
            )}
            <span className="muted small"><Ago ts={thread.updatedAt} /></span>
          </div>
        </div>
        {thread.activeTurnId && (
          <IconButton label={translate("composer.stop")} onClick={() => send({ type: "interrupt", threadId: thread.id })}><Square size={14} /></IconButton>
        )}
        {/* Also in the "…" menu, so a slim pane hides them and keeps room for the title. */}
        <span className="pane-extra">
        {thread.state !== "done" && !narrow && (
          <IconButton label={translate("threadPane.mark_as_done")} onClick={() => send({ type: "setThreadState", threadId: thread.id, state: "done" })}><CheckCheck size={16} /></IconButton>
        )}
        {!narrow && <IconButton label={translate("threadPane.rename")} onClick={() => setRenaming(true)}><Pencil size={15} /></IconButton>}
        {!narrow && <IconButton label={thread.archived ? translate("threadContext.reopen") : translate("threadContext.archive")} onClick={() => send({ type: "archiveThread", threadId: thread.id, archived: !thread.archived })}>
          {thread.archived ? <ArchiveRestore size={16} /> : <Archive size={16} />}
        </IconButton>}
        {thread.kind === "worker" && !thread.activeTurnId && !narrow && (
          <IconButton label={translate("threadPane.fork_try_a_different_approach_in_a")} onClick={() => (setForkedAt({ at: Date.now(), text: "" }), send({ type: "forkThread", threadId: thread.id }))}><GitFork size={15} /></IconButton>
        )}
        {!narrow && <IconButton label={translate("threadPane.delete_thread")} onClick={() => setDeleting(true)}><Trash2 size={15} /></IconButton>}
        </span>
        {exporting && <ExportDialog thread={thread} onClose={() => setExporting(false)} />}
        <MoreMenu items={[
          { label: translate("backup.export_chat"), run: () => setExporting(true) },
          { label: thread.pinnedAt ? translate("threadContext.unpin") : translate("threadContext.pin"), run: () => send({ type: "pinThread", threadId: thread.id, pinned: !thread.pinnedAt }) },
          ...(thread.state !== "done" ? [{ label: translate("threadPane.mark_as_done"), run: () => send({ type: "setThreadState", threadId: thread.id, state: "done" }) }] : []),
          { label: translate("threadPane.rename"), run: () => setRenaming(true) },
          { label: thread.archived ? translate("threadContext.reopen") : translate("threadContext.archive"), run: () => send({ type: "archiveThread", threadId: thread.id, archived: !thread.archived }) },
          ...(!thread.activeTurnId ? [{ label: translate("threadPane.fork"), run: () => { setForkedAt({ at: Date.now(), text: "" }); send({ type: "forkThread", threadId: thread.id }); } }] : []),
          { label: translate("threadPane.delete_thread"), run: () => setDeleting(true) },
        ]} />
        <IconButton label={translate("threadPane.close_thread")} shortcut="Esc" onClick={onClose}><X size={16} /></IconButton>
        <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={translate("threadPane.delete_the_thread", { title: thread.title })} confirm={translate("threadPane.delete_thread_2")} onConfirm={() => (send({ type: "deleteThread", threadId: thread.id }), onClose())}>
          <p>{translate("threadPane.this_threads_conversation_and_output_listing_will")}{thread.activeTurnId ? translate("threadPane.current_work_will_also_stop") : ""}</p>
          <p className="muted small">{translate("threadPane.use_archive_to_hide_it_from_the")}</p>
        </ConfirmDialog>
      </header>
      <div className="tabs">
        <button className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>{translate("conversation.chat")}</button>
        <button className={tab === "review" ? "on" : ""} onClick={() => setTab("review")}>{thread.worktree ? translate("threadPane.changes") : translate("library.outputs")}</button>
      </div>
      {tab === "review" && <ReviewPanel thread={thread} review={state.reviews[thread.id]} send={send} />}
      {tab === "chat" && cl.steps.length > 0 && (
        <div className="steps">
          <button className="steps-head" onClick={() => setShowSteps(!showSteps)}>
            <span>{cl.header ?? translate("threadPane.progress")}</span>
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
    </aside>
  );
}

/** How much of the model's context the thread uses, and whether Codex has had to compact it. */
function ContextMeter({ context }: { context: Thread["context"] }) {
  if (!context?.window || !context.used) return context?.compactions ? <span className="muted small">{translate("threadPane.automatic_compaction")}{" "}{context.compactions}{translate("threadPane.times")}</span> : null;
  const pct = Math.min(100, Math.round((context.used / context.window) * 100));
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  return (
    <span className={`context-meter muted small ${pct >= 80 ? "high" : ""}`} title={translate("threadPane.context_tokens_when_full_codex_summarizes_earlier", { value: k(context.used), value2: k(context.window), value3: context.compactions ? translate("threadPane.auto_compaction_count", { count: context.compactions }) : "" })}>
      <span className="context-bar"><span style={{ width: `${pct}%` }} /></span>{translate("threadPane.context")}{" "}{pct}%{context.compactions ? translate("threadPane.compactions", { compactions: context.compactions }) : ""}
    </span>
  );
}
