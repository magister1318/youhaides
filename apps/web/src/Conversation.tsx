import {unseenCompletion} from "./workspaceLogic.ts";
import {ActivityLine} from "./Activity.tsx";
import { messageImageUrl } from "./gallery.ts";
import { formatDate, t as translate, useLocale } from "./i18n/index.ts";
import { buildItems, type Item } from "./conversationItems.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, Brain, Check, ChevronRight, Copy, GitFork, Pencil, FilePen, Globe, Hammer, ListChecks, Terminal } from "lucide-react";
import type { Approval, ApprovalChange, Attachment, Decision, FormField, Message, Thread } from "../../../packages/core/src/types.ts";
import type { YouhanessState, Outgoing, PageCommand } from "./useYouhaness.ts";
import { Markdown } from "./Markdown.tsx";
import { FileCard, OutputCards, linkedFile, openFile } from "./Outputs.tsx";
import { attachmentFileView } from "./fileViews.ts";
import { formatBytes } from "./fileCache.ts";
import { Diff } from "./Review.tsx";
import { StateDot, parseChecklist, useThreadStatus } from "./ui.tsx";
import { editAgain } from "./drafts.ts";
import { RetryImage } from "./RetryImage.tsx";
import { heicNote, isHeic } from "./uploadImage.ts";

type Send = (cmd: PageCommand) => void;

export function MessageList({ state, send, thread, onSelect, openId, confirmAt }: {
  state: YouhanessState;
  send: Send;
  thread: Thread;
  onSelect: (id: string) => void;
  openId: string | null;
  /** Completion time of this thread's result the person opened on purpose. */
  confirmAt?: number;
}) {
  const messages = useMemo(() => state.messages.filter((m) => m.threadId === thread.id), [state.messages, thread.id]);
  const decisions = useMemo(() => state.decisions.filter((d) => d.threadId === thread.id), [state.decisions, thread.id]);
  const approvals = state.approvals.filter((a) => a.threadId === thread.id);
  const outgoing = state.outbox.filter((o) => o.threadId === thread.id);
  const isCoord = thread.kind === "coordinator";
  const locale = useLocale();
  const items = useMemo(() => buildItems(messages, decisions, isCoord), [messages, decisions, isCoord, locale]);
  const threadsById = useMemo(() => new Map(state.threads.map((t) => [t.id, t])), [state.threads]);
  const hasOlder = !!state.olderMessages?.includes(thread.id);
  const busy = thread.activeTurnId !== null;
  const last = messages.at(-1);

  // Only the rows near the viewport are in the DOM, so long threads stay fast.
  const scroller = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => 72,
    overscan: 6,
    getItemKey: (i) => itemKey(items[i]!),
  });
  // The reading anchor below keeps the view in place; the virtualizer must not move it too.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange=()=>false;
  const total = virtualizer.getTotalSize();

  // Follow new output only while the person is at the bottom; scrolling up stops it.
  const follow=useRef(true);
  const [far,setFar]=useState(false);
  const initialReceipt=useRef(thread.completion?.at);
  const [stuck, setStuck] = useState(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stuck && follow.current) el.scrollTop = el.scrollHeight;
  }, [stuck, total, items.length, last?.text, approvals.length, outgoing.length]);
  useEffect(() => {follow.current=true;setStuck(true)}, [thread.id]);

  // A finished thread's result counts as seen only when it is really shown: the last row
  // is on screen at the bottom, in an active window with nothing open over it. A result
  // that was already waiting when this view opened also needs the person to have opened
  // it on purpose (`confirmAt`).
  const lastVisible = useLastRowVisible(scroller, items.length, virtualizer.getVirtualItems().at(-1)?.index);
  const active = useActiveWindow();
  const covered = useCovered(lastVisible && active && unseenCompletion(thread));
  useEffect(()=>{
    const at=thread.completion?.at, el=scroller.current;
    if(!el||!state.connected||!unseenCompletion(thread)||!at||!last||last.partial||!stuck||(at===initialReceipt.current&&confirmAt!==at))return;
    if(!active||!lastVisible||covered||el.scrollHeight-el.clientHeight-el.scrollTop>=60)return;
    initialReceipt.current=at;
    send({type:"seeCompletions",items:[{threadId:thread.id,at}],seen:true});
  },[state.connected,thread.completion?.at,thread.completion?.seen,thread.activeTurnId,thread.state,last?.partial,last?.id,confirmAt,stuck,active,lastVisible,covered]);

  // The message being read stays where it is on screen while rows above it change
  // height (an image or code block finishing layout) or older messages load above it.
  // Browser scroll anchoring cannot follow the virtual rows (`overflow-anchor: none` on
  // `.messages`), so the first row in view is remembered by its key with its offset from
  // the top, and put back after every layout change. When scrollTop changed since the
  // anchor was taken, the person scrolled: the anchor is taken again instead.
  const list = useRef<HTMLDivElement>(null);
  const reading = useRef<{ key: string; offset: number; scrollTop: number } | null>(null);
  const indexOfKey = useMemo(() => new Map(items.map((it, i) => [itemKey(it), i])), [items]);
  const listTop = (el: HTMLDivElement) =>
    list.current ? list.current.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop : 0;
  const takeAnchor = (el: HTMLDivElement) => {
    const base = listTop(el), top = el.scrollTop;
    const first = virtualizer.measurementsCache.find((m) => base + m.end > top);
    reading.current = first ? { key: String(first.key), offset: base + first.start - top, scrollTop: top } : null;
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (follow.current) { reading.current = null; return; }
    const a = reading.current;
    const i = a && Math.abs(el.scrollTop - a.scrollTop) < 1 ? indexOfKey.get(a.key) : undefined;
    const m = i === undefined ? undefined : virtualizer.measurementsCache[i];
    if (!a || !m) return takeAnchor(el);
    const want = listTop(el) + m.start - a.offset;
    if (Math.abs(want - el.scrollTop) > 0.5) el.scrollTop = want;
    a.scrollTop = el.scrollTop;
  });

  // Scrolling near the top loads the previous page; the anchor keeps the view where it was.
  // A view still following the bottom (a short thread filling up) keeps following it.
  const loading = useRef(false);
  useEffect(() => { loading.current = false; }, [thread.id, hasOlder, state.historyReceived?.[thread.id]]);
  const maybeLoadOlder = (el: HTMLDivElement) => {
    if (!hasOlder || loading.current || el.scrollTop > 300) return;
    loading.current = true;
    send({ type: "loadHistory", threadId: thread.id, before: messages[0]?.id, limit: 150 });
  };
  // A thread opened for the first time has only its last reply: load more until the view is full.
  useEffect(() => {
    const el = scroller.current;
    if (el && hasOlder && el.scrollHeight <= el.clientHeight + 300) maybeLoadOlder(el);
  }, [thread.id, hasOlder, messages.length]);

  return (
    <> <div className="scroll-area">
      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          setFar(el.scrollHeight-el.scrollTop>=2*el.clientHeight);
          follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<60;
          setStuck(follow.current);
          if (!follow.current) takeAnchor(el);
          maybeLoadOlder(el);
        }}
      >
        {thread.interrupted && (
          <div className="messages-inner">
            <div className="card interrupted">
              <div>{translate(isCoord ? "conversation.chat_interrupted" : "conversation.thread_interrupted")}</div>
              <button className="btn primary sm" onClick={() => send({ type: "resumeThread", threadId: thread.id })}>{translate("conversation.resume")}</button>
            </div>
          </div>
        )}
        {hasOlder && <div className="older-hint muted small">{translate("conversation.scroll_up_to_load_earlier_messages")}</div>}
        {items.length === 0 && (
          <div className="empty-chat">
            <img className="empty-mark" src="/logo.svg" alt="" />
            <h2>{isCoord ? translate("conversation.what_would_you_like_to_delegate") : translate("conversation.starting_soon")}</h2>
            <p>
              {isCoord
                ? translate("conversation.describe_what_you_want_to_do_the")
                : translate("conversation.the_coordinator_starts_this_thread_you_can")}
            </p>
          </div>
        )}
        <div className="virtual" ref={list} style={{ height: total }}>
          {virtualizer.getVirtualItems().map((row) => {
            const it = items[row.index]!;
            return (
              <div key={row.key} data-index={row.index} ref={virtualizer.measureElement} className="virtual-row" style={{ transform: `translateY(${row.start}px)` }}>
                <div className="messages-inner">
                  {it.kind === "msg" ? (
                    <MessageRow m={it.m} thread={thread} threadsById={threadsById} onSelect={onSelect} openId={openId} send={send} />
                  ) : it.kind === "cards" ? (
                    <div className="cards">
                      {it.ms.map((m) => <MessageRow key={m.id} m={m} thread={thread} threadsById={threadsById} onSelect={onSelect} openId={openId} send={send} />)}
                    </div>
                  ) : it.kind === "tools" ? (
                    <ToolGroup ms={it.ms} running={busy && row.index === items.length - 1} />
                  ) : (
                    <DecisionCard d={it.d} send={send} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="messages-inner tail">
          {outgoing.map((o) => <OutgoingRow key={o.clientId} o={o} connected={state.connected} send={send} />)}
          {approvals.map((a) => <ApprovalCard key={a.id} a={a} send={send} />)}
          {thread.state === "failed" && thread.failure?.input && !busy && (
            <div className="card interrupted">
              <div>{translate("conversation.failed_retry_hint")}</div>
              <button className="btn primary sm" onClick={() => send({ type: "retryThread", threadId: thread.id })}>{translate("conversation.try_again")}</button>
            </div>
          )}
        </div>
      </div>
      {!stuck && far && (
        <button className="to-bottom" onClick={() => {follow.current=true;setStuck(true)}} aria-label={translate("conversation.jump_to_latest_message")}>
          <ArrowDown size={16} />
        </button>
      )}
    </div>{busy&&!approvals.length&&thread.state!=="blocked"&&<ActivityLine thread={thread} last={last}/>}</>
  );
}

const COVER = "[role=dialog],[role=menu],[role=alertdialog]";

/** Whether the last row of the list intersects the scroller. */
function useLastRowVisible(scroller: React.RefObject<HTMLDivElement | null>, count: number, lastRendered: number | undefined) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = scroller.current;
    const row = el?.querySelector(`.virtual-row[data-index="${count - 1}"]`);
    if (!el || !row || lastRendered !== count - 1) { setVisible(false); return; }
    const io = new IntersectionObserver(([e]) => setVisible(!!e?.isIntersecting && e.intersectionRect.height > 0), { root: el });
    io.observe(row);
    return () => io.disconnect();
  }, [scroller, count, lastRendered]);
  return visible;
}

/** The page is shown and its window has focus. */
function useActiveWindow() {
  const read = () => !document.hidden && document.hasFocus();
  const [active, setActive] = useState(read);
  useEffect(() => {
    const on = () => setActive(read());
    window.addEventListener("focus", on);
    window.addEventListener("blur", on);
    document.addEventListener("visibilitychange", on);
    return () => {
      window.removeEventListener("focus", on);
      window.removeEventListener("blur", on);
      document.removeEventListener("visibilitychange", on);
    };
  }, []);
  return active;
}

/** A dialog or menu covers the page. Watched only while `watch` is set. */
function useCovered(watch: boolean) {
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (!watch) return;
    const read = () => setCovered(!!document.querySelector(COVER));
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role"] });
    return () => mo.disconnect();
  }, [watch]);
  return covered;
}

const itemKey = (it: Item) => (it.kind === "msg" ? it.m.id : it.kind === "decision" ? it.d.id : it.ms[0]!.id);

function MessageRow({ m, thread, threadsById, onSelect, openId, send }: {
  send: Send;
  m: Message;
  thread: Thread;
  threadsById: Map<string, Thread>;
  onSelect: (id: string) => void;
  openId: string | null;
}) {
  // A link to a file opens it in the viewer: the reporting thread's folder first, then any thread's.
  const openLink = (href: string) => {
    const f = linkedFile(href, m.outputs, [threadsById.get(m.fromThreadId ?? ""), thread, ...threadsById.values()]);
    if (f) openFile({ ...f, galleryThreadId: thread.id });
    return !!f;
  };
  if (m.threadRef) {
    const t = threadsById.get(m.threadRef);
    return t ? <ThreadCard t={t} active={openId === t.id} onSelect={onSelect} /> : null;
  }
  // A worker at rest can be split from any message: from an answer, carrying it on; from the person's own, to say it differently.
  const fork = thread.kind === "worker" && !thread.activeTurnId
    ? (before: boolean) => {
        window.dispatchEvent(new CustomEvent("youhaness:forking", { detail: { parent: thread.id, text: before ? m.text : "" } }));
        send({ type: "forkThread", threadId: thread.id, messageId: m.id, before });
      }
    : undefined;
  if (m.author === "user") {
    return (
      <div tabIndex={0} className="msg user">
        {m.attachments?.length ? <Attachments list={m.attachments} threadId={m.threadId} messageId={m.id} /> : null}
        <div className={`bubble ${m.cancelled ? "cancelled-input" : ""}`}><Markdown text={m.text} resolveImage={s=>messageImageUrl(m,s)??s} openLink={openLink} />{m.cancelled && <span className="muted small">{translate("conversation.canceled_instruction")}</span>}</div>
        <MsgActions m={m} onEdit={() => editAgain(thread.id, m.text)} onFork={fork && (() => fork(true))} forkLabel={translate("conversation.fork_here_to_edit_and_resend_in")} />
      </div>
    );
  }
  if (m.author === "system") return <div className="msg system">{m.text}</div>;
  if (m.author === "thread" && thread.kind === "coordinator") {
    const from = threadsById.get(m.fromThreadId ?? "");
    return <ReportRow m={m} from={from ?? null} onSelect={onSelect} openLink={openLink} />;
  }
  if (m.author === "thread" || (m.author === "coordinator" && thread.kind === "worker")) {
    // A report from a thread, or the coordinator steering this thread.
    const from = m.author === "thread" ? threadsById.get(m.fromThreadId ?? "") : null;
    return (
      <div className="msg relay">
        <div className="relay-head">
          {from ? (
            <button className="link" onClick={() => onSelect(from.id)}>
              <StateDot thread={from} /> {from.title}
            </button>
          ) : (
            <b>{translate("appDialogs.coordinator")}</b>
          )}
          <span className="muted">{m.author === "thread" ? translate("conversation.forwarded") : translate("conversation.instruction")}</span>
        </div>
        <Markdown text={m.text} resolveImage={s=>messageImageUrl(m,s)??s} openLink={openLink} />
        {m.outputs?.length ? <OutputCards outputs={m.outputs} galleryThreadId={m.threadId} messageId={m.id} /> : null}
      </div>
    );
  }
  return (
    <div tabIndex={0} className="msg agent">
      <Markdown text={m.text} resolveImage={s=>messageImageUrl(m,s)??s} openLink={openLink} />
      {m.partial && <span aria-hidden="true">▏</span>}
      {m.outputs?.length ? <OutputCards outputs={m.outputs} galleryThreadId={m.threadId} messageId={m.id} /> : null}
      {!m.partial && <MsgActions m={m} onFork={fork && (() => fork(false))} forkLabel={translate("conversation.fork_here_to_try_a_different_approach")} />}
    </div>
  );
}

const timeFormat = { hour: "numeric", minute: "2-digit" } as const;
const dateTimeFormat = { dateStyle: "medium", timeStyle: "short" } as const;

/** Under a message, on hover: when it was sent, copy, and for the person's own, edit and send again. */
function MsgActions({ m, onEdit, onFork, forkLabel }: { m: Message; onEdit?: () => void; onFork?: () => void; forkLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const today = new Date(m.ts).toDateString() === new Date().toDateString();
  const copy = () => {
    void navigator.clipboard?.writeText(m.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="msg-actions">
      <time dateTime={new Date(m.ts).toISOString()} title={formatDate(m.ts, dateTimeFormat)}>{formatDate(m.ts, today ? timeFormat : dateTimeFormat)}</time>
      <button className="icon-btn" onClick={copy} aria-label={translate("conversation.copy")} title={translate("conversation.copy")}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>
      {onEdit && <button className="icon-btn" onClick={onEdit} aria-label={translate("conversation.edit_and_resend")} title={translate("conversation.edit_and_resend")}><Pencil size={13} /></button>}
      {onFork && <button className="icon-btn" onClick={onFork} aria-label={forkLabel} title={forkLabel}><GitFork size={13} /></button>}
    </div>
  );
}

/** A message on its way: shown at once, with what is holding it up. */
function OutgoingRow({ o, connected, send }: { o: Outgoing; connected: boolean; send: Send }) {
  const files = [...(o.cmd.uploads ?? []).map((u) => u.name), ...(o.files ?? []).map((f) => f.file.name)];
  const p = o.progress;
  const status =
    o.status === "failed" ? translate("conversation.could_not_send", { value: o.error ? `: ${o.error}` : "" })
    : o.status === "uploading" ? translate("conversation.uploading_files", { value: p ? ` ${formatBytes(p.loaded)} / ${formatBytes(p.total)} (${Math.floor((p.loaded / p.total) * 100)}%)` : "" })
    : o.status === "waiting" || !connected ? translate("conversation.sends_when_connected")
    : translate("conversation.sending");
  return (
    <div className={`msg user outgoing ${o.status}`}>
      {files.length ? <div className="muted small">{translate("conversation.files_count", { count: files.length })}{" "}{files.join(", ")}</div> : null}
      <div className="bubble">{o.cmd.text}</div>
      {o.status === "uploading" && p ? <progress className="outgoing-bar" value={p.loaded} max={p.total} /> : null}
      <div className="outgoing-status small">
        {o.status !== "failed" && <span className="spinner" />}
        <span>{o.cmd.type === "spawnThread" ? translate("conversation.new_thread", { status }) : status}</span>
        {o.status === "failed" && (
          <>
            <button className="link" onClick={() => send({ type: "retrySend", clientId: o.clientId })}>{translate("conversation.resend")}</button>
            <button className="link" onClick={() => send({ type: "dropSend", clientId: o.clientId })}>{translate("conversation.remove")}</button>
          </>
        )}
      </div>
    </div>
  );
}

function Attachments({ list, threadId, messageId }: { list: Attachment[]; threadId: string; messageId: string }) {
  return (
    <div className="msg-attachments">
      {list.map((a, i) =>
        isHeic({ name: a.name, type: a.mime }) ? (
          <div key={a.url}><FileCard file={attachmentFileView(a, threadId, `${messageId}:a${i}`)} /><p className="muted small">{heicNote()}</p><a className="btn sm" href={`${a.url}?download`}>{translate("conversation.download_original")}</a></div>
        ) : a.mime.startsWith("image/") ? (
          <AttachmentImage key={i} attachment={a} galleryThreadId={threadId} galleryKey={`${messageId}:a${i}`} />
        ) : (
          <FileCard key={a.url} file={attachmentFileView(a, threadId, `${messageId}:a${i}`)} />
        ),
      )}
    </div>
  );
}

function AttachmentImage({ attachment: a, galleryThreadId, galleryKey }: { attachment: Attachment; galleryThreadId: string; galleryKey: string }) {
  const [error, setError] = useState("");
  const [src, setSrc] = useState(a.thumb ?? a.url);
  const failed = async () => {
    if (src !== a.url) { setSrc(a.url); return; }
    try {
      const res = await fetch(a.url, { headers: { range: "bytes=0-0" } });
      setError(res.ok ? translate("conversation.this_browser_cannot_display_the_photo_download") : await res.text());
    } catch { setError(translate("conversation.could_not_load_the_file_check_the")); }
  };
  if (error) return <div><FileCard file={attachmentFileView(a, galleryThreadId, galleryKey)} /><p className="muted small">{error}</p><a className="btn sm" href={`${a.url}?download`}>{translate("conversation.download_original")}</a></div>;
  return <button className="attachment-img" onClick={() => openFile(attachmentFileView(a, galleryThreadId, galleryKey))} title={a.name}>
    <RetryImage src={src} alt={a.name} loading="lazy" onError={() => void failed()} />
  </button>;
}

function ThreadCard({ t, active, onSelect }: { t: Thread; active: boolean; onSelect: (id: string) => void }) {
  const cl = parseChecklist(t.checklist);
  const { status, label } = useThreadStatus()(t);
  return (
    <button className={`thread-card-inline ${active ? "active" : ""}`} onClick={() => onSelect(t.id)}>
      <StateDot thread={t} />
      <span className="tc-title">{t.title}</span>
      <span className="tc-sub">
        {cl.current && status === "working" ? cl.current : label}
        {cl.steps.length > 0 && t.state !== "done" && ` · ${cl.done}/${cl.steps.length}`}
      </span>
      <ChevronRight size={15} className="tc-chev" />
    </button>
  );
}

/** A thread's report in the project chat: one quiet line; the coordinator's reply below it carries the gist. */
function ReportRow({ m, from, onSelect, openLink }: { m: Message; from: Thread | null; onSelect: (id: string) => void; openLink: (href: string) => boolean }) {
  const [open, setOpen] = useState(false);
  // Reports saved before 1.5.0 may hold the literal "undefined"; new ones are refused in core.
  if (!m.text?.trim() || m.text === "undefined") m = { ...m, text: translate("conversation.empty_report") };
  return (
    <div className={`report ${open ? "open" : ""}`}>
      <div className="report-head">
        <button className="report-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronRight size={13} className="chev" />
          <span className="report-label">{from ? from.title : translate("conversation.thread")}</span>
          <span className="report-kind">{translate("conversation.report")}</span>
          {!open && <span className="report-peek">{peek(m.text)}</span>}
        </button>
        {from && (
          <button className="report-open" onClick={() => onSelect(from.id)}>{translate("appDialogs.open_thread")}</button>
        )}
      </div>
      {m.outputs?.length ? <OutputCards outputs={m.outputs} galleryThreadId={m.threadId} messageId={m.id} /> : null}
      {open && (
        <div className="report-body">
          <Markdown text={m.text} resolveImage={s=>messageImageUrl(m,s)??s} openLink={openLink} />
        </div>
      )}
    </div>
  );
}

/** The report as one line, without the "done." opener most reports start with. */
const peek = (text: string) => text.replace(/\s+/g, " ").trim().replace(/^(조사|작업)?\s*완료[.:]?\s*/, "");

const TOOL_META: Record<string, { icon: typeof Terminal; unit: (n: number) => string }> = {
  command: { icon: Terminal, unit: (n) => translate("conversation.ran_commands", { n }) },
  fileChange: { icon: FilePen, unit: (n) => translate("conversation.changed_files", { n }) },
  webSearch: { icon: Globe, unit: (n) => translate("conversation.searched_the_web_times", { n }) },
  tool: { icon: Hammer, unit: (n) => translate("conversation.used_tools_times", { n }) },
  reasoning: { icon: Brain, unit: (n) => translate("conversation.reasoned_times", { n }) },
  plan: { icon: ListChecks, unit: () => translate("conversation.plan") },
};

/** A run of tool calls, folded into one summary line that expands to the details. */
function ToolGroup({ ms, running }: { ms: Message[]; running: boolean }) {
  const [open, setOpen] = useState(false);
  const counts = new Map<string, number>();
  for (const m of ms) counts.set(m.activity!.kind, (counts.get(m.activity!.kind) ?? 0) + 1);
  const summary = [...counts].map(([k, n]) => (TOOL_META[k] ?? TOOL_META.tool!).unit(n)).join(", ");
  const failed = ms.filter((m) => /fail|declin/i.test(m.activity!.status)).length;
  return (
    <div className={`tools ${open ? "open" : ""}`}>
      <button className="tools-head" onClick={() => setOpen(!open)}>
        {running ? <span className="dot working" /> : <ChevronRight size={14} className="chev" />}
        <span>{summary}</span>
        {failed > 0 && <span className="tools-failed">{translate("conversation.failed")}{" "}{failed}</span>}
      </button>
      {open && (
        <div className="tools-list">
          {ms.map((m) => <ToolRow key={m.id} a={m.activity!} />)}
        </div>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = { get completed() { return translate("conversation.done"); }, get failed() { return translate("conversation.failed"); }, get declined() { return translate("conversation.declined"); }, get inProgress() { return translate("conversation.in_progress"); } };

/** One tool call; with a detail (output, diff, result, reasoning), it opens to show it. */
function ToolRow({ a }: { a: NonNullable<Message["activity"]> }) {
  const [open, setOpen] = useState(false);
  const Icon = (TOOL_META[a.kind] ?? TOOL_META.tool!).icon;
  const head = (
    <>
      <Icon size={13} />
      <code>{a.summary || translate("conversation.web_search")}</code>
      {a.status && <span className={`tool-status ${a.status}`}>{STATUS_LABEL[a.status] ?? a.status}</span>}
      {a.detail && <ChevronRight size={12} className="chev" />}
    </>
  );
  if (!a.detail) return <div className="tool-row">{head}</div>;
  return (
    <div className={`tool-item ${open ? "open" : ""}`}>
      <button className="tool-row" onClick={() => setOpen(!open)} aria-expanded={open}>{head}</button>
      {open && (
        a.kind === "reasoning" || a.kind === "plan" ? <div className="tool-detail prose"><Markdown text={a.detail} /></div>
        : a.kind === "fileChange" ? <div className="tool-detail"><Markdown text={`\`\`\`\`diff\n${a.detail}\n\`\`\`\``} /></div>
        : <pre className="tool-detail">{a.detail}</pre>
      )}
    </div>
  );
}

export function DecisionCard({ d, send }: { d: Decision; send: Send }) {
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const answered = d.chosen !== null || !!d.answer;
  const closed = answered || !!d.withdrawn;
  return (
    <div className={`card decision ${closed ? "closed" : ""}`}>
      <div className="card-title">{d.question}</div>
      {d.context && <div className="decision-context">{d.context}</div>}
      <div className="options column">
        {d.options.map((o, i) => (
          <button
            key={i}
            disabled={closed}
            className={`option ${d.chosen === i ? "chosen" : ""}`}
            onClick={() => send({ type: "chooseDecision", id: d.id, choice: i })}
          >
            <span className="option-label">
              {o}
              {d.recommended === i && <span className="badge">{translate("conversation.recommended")}</span>}
            </span>
            {d.consequences?.[i] && <span className="option-detail">{d.consequences[i]}</span>}
          </button>
        ))}
      </div>
      {d.reason && d.recommended !== null && <div className="muted small">{translate("conversation.why_its_recommended")}{" "}{d.reason}</div>}
      {d.answer && <div className="muted small">{translate("conversation.answered_in_writing")}{" "}{d.answer}</div>}
      {d.withdrawn && !answered && <div className="muted small">{translate("conversation.the_thread_withdrew_this_question")}</div>}
      {!closed && (writing ? (
        <form className="decline-row" onSubmit={(e) => (e.preventDefault(), text.trim() && send({ type: "answerDecision", id: d.id, text: text.trim() }))}>
          <input autoFocus className="input" placeholder={translate("conversation.write_an_answer_instead")} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn primary sm" type="submit" disabled={!text.trim()}>{translate("conversation.send")}</button>
          <button className="btn sm" type="button" onClick={() => setWriting(false)}>{translate("backup.cancel")}</button>
        </form>
      ) : (
        <button className="link small" onClick={() => setWriting(true)}>{translate("conversation.write_an_answer")}</button>
      ))}
    </div>
  );
}

const APPROVAL_TITLE: Record<Approval["kind"], string> = {
  get command() { return translate("conversation.allow_this_command_to_run"); },
  get fileChange() { return translate("conversation.allow_this_file_to_be_changed"); },
  get mcpTool() { return translate("conversation.allow_this_mcp_tool_to_run"); },
  get permissions() { return translate("conversation.grant_additional_permissions"); },
};

export function ApprovalCard({ a, send, title }: { a: Approval; send: Send; title?: string }) {
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const patch = useMemo(() => (a.changes?.length ? changesPatch(a.changes) : ""), [a.changes]);
  const decline = () => send({ type: "resolveApproval", id: a.id, decision: "decline", ...(note.trim() ? { note: note.trim() } : {}) });
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries((a.form ?? []).filter((f) => f.default !== undefined).map((f) => [f.name, f.default])));
  const missing = (a.form ?? []).filter((f) => f.required && (values[f.name] === undefined || values[f.name] === "" || (Array.isArray(values[f.name]) && !(values[f.name] as unknown[]).length)));
  if (a.form?.length || a.url) {
    return (
      <div className="card approval">
        <div className="card-title">{title ?? (a.url ? translate("conversation.the_mcp_server_needs_you_to_complete") : translate("conversation.the_mcp_server_is_requesting_information"))}</div>
        <div className="approval-message">{a.summary}</div>
        {a.reason && <div className="muted">{a.reason}</div>}
        {a.url && (
          <div className="muted small">
            <a href={a.url} target="_blank" rel="noreferrer">{translate("conversation.open_page")}</a>{translate("conversation.when_you_finish_on_that_page_select")}{" "}</div>
        )}
        {!!a.form?.length && (
          <div className="elicit-form">
            {a.form.map((f) => <FormInput key={f.name} f={f} value={values[f.name]} set={(v) => setValues((o) => ({ ...o, [f.name]: v }))} />)}
          </div>
        )}
        {declining ? (
          <form className="decline-row" onSubmit={(e) => (e.preventDefault(), decline())}>
            <input autoFocus className="input" placeholder={translate("conversation.reason_for_declining_optional")} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn danger sm" type="submit">{translate("conversation.decline")}</button>
            <button className="btn sm" type="button" onClick={() => setDeclining(false)}>{translate("backup.cancel")}</button>
          </form>
        ) : (
          <div className="options">
            <button className="btn primary sm" disabled={missing.length > 0} title={missing.length ? translate("conversation.required_fields", { value: missing.map((f) => f.label).join(", ") }) : undefined} onClick={() => send({ type: "resolveApproval", id: a.id, decision: "accept", ...(a.form?.length ? { content: values } : {}) })}>
              {a.url ? translate("conversation.done_2") : translate("conversation.send")}
            </button>
            <button className="btn danger sm" onClick={() => setDeclining(true)}>{translate("conversation.decline_2")}</button>
            <button className="btn sm" onClick={() => send({ type: "resolveApproval", id: a.id, decision: "cancel" })}>{translate("conversation.later")}</button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="card approval">
      <div className="card-title">{title ?? APPROVAL_TITLE[a.kind]}</div>
      <code className="block">{a.summary}</code>
      {a.cwd && <div className="muted small">{translate("conversation.folder")}{" "}{a.cwd}</div>}
      {a.reason && <div className="muted">{translate("conversation.reason")}{" "}{a.reason}</div>}
      {patch && (
        <div className="approval-diff">
          <Diff patch={patch} truncated={!!a.changes?.some((c) => c.cut)} />
        </div>
      )}
      {declining ? (
        <form className="decline-row" onSubmit={(e) => (e.preventDefault(), decline())}>
          <input autoFocus className="input" placeholder={translate("conversation.reason_for_denying_or_what_to_do")} value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn danger sm" type="submit">{translate("conversation.deny")}</button>
          <button className="btn sm" type="button" onClick={() => setDeclining(false)}>{translate("backup.cancel")}</button>
        </form>
      ) : (
        <div className="options">
          <button className="btn primary sm" onClick={() => send({ type: "resolveApproval", id: a.id, decision: "accept" })}>{translate("conversation.allow")}</button>
          <button className="btn sm" onClick={() => send({ type: "resolveApproval", id: a.id, decision: "acceptForSession" })}>{translate("conversation.always_allow_in_this_thread")}</button>
          {a.allow && (
            <button className="btn sm" title={translate("conversation.no_thread_in_this_project_will_ask")} onClick={() => send({ type: "resolveApproval", id: a.id, decision: "acceptForProject" })}>{translate("conversation.always_allow_in_project")}{" "}{a.allow.label}
            </button>
          )}
          <button className="btn danger sm" onClick={() => setDeclining(true)}>{translate("conversation.deny_2")}</button>
        </div>
      )}
    </div>
  );
}

/** One field of an MCP server's form. */
function FormInput({ f, value, set }: { f: FormField; value: unknown; set: (v: unknown) => void }) {
  const label = (
    <span className="elicit-label">
      {f.label}
      {f.required && <span className="req"> *</span>}
    </span>
  );
  const hint = f.description && <span className="muted small">{f.description}</span>;
  if (f.type === "boolean") {
    return (
      <label className="elicit-field check">
        <input type="checkbox" checked={value === true} onChange={(e) => set(e.target.checked)} />
        {label}
        {hint}
      </label>
    );
  }
  if (f.type === "choices") {
    const picked = Array.isArray(value) ? (value as string[]) : [];
    return (
      <fieldset className="elicit-field">
        {label}
        {hint}
        {(f.options ?? []).map((o) => (
          <label key={o.value} className="check">
            <input type="checkbox" checked={picked.includes(o.value)} onChange={(e) => set(e.target.checked ? [...picked, o.value] : picked.filter((p) => p !== o.value))} />
            {o.label}
          </label>
        ))}
      </fieldset>
    );
  }
  if (f.type === "choice") {
    return (
      <label className="elicit-field">
        {label}
        {hint}
        <select className="input" value={value === undefined ? "" : String(value)} onChange={(e) => set(e.target.value)}>
          <option value="">{translate("conversation.select_an_option")}</option>
          {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
    );
  }
  const numeric = f.type === "number" || f.type === "integer";
  const kind = numeric ? "number" : f.format === "email" ? "email" : f.format === "uri" ? "url" : f.format === "date" ? "date" : f.format === "date-time" ? "datetime-local" : "text";
  return (
    <label className="elicit-field">
      {label}
      {hint}
      <input
        className="input"
        type={kind}
        value={value === undefined ? "" : String(value)}
        step={f.type === "integer" ? 1 : undefined}
        {...(numeric ? { min: f.min, max: f.max } : { minLength: f.min, maxLength: f.max })}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
}

/** The changes of a file approval as one unified diff, for the diff view. */
function changesPatch(changes: ApprovalChange[]): string {
  return changes
    .map((c) => {
      const body = c.kind === "add" ? c.diff.split("\n").map((l) => `+${l}`).join("\n") : c.kind === "delete" ? translate("conversation.file_deleted") : c.diff;
      return `diff --git a/${c.path} b/${c.path}\n${body}`;
    })
    .join("\n");
}
