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
import { STATE_LABEL, StateDot, parseChecklist } from "./ui.tsx";
import { editAgain } from "./drafts.ts";
import { RetryImage } from "./RetryImage.tsx";
import { HEIC_NOTE, isHeic } from "./uploadImage.ts";

type Send = (cmd: PageCommand) => void;

type Item =
  | { kind: "msg"; ts: number; m: Message }
  | { kind: "tools"; ts: number; ms: Message[] }
  | { kind: "cards"; ts: number; ms: Message[] }
  | { kind: "decision"; ts: number; d: Decision };

/** Messages, decision cards and grouped tool activity of one thread, in time order. */
function buildItems(messages: Message[], decisions: Decision[], quiet: boolean): Item[] {
  const items: Item[] = [];
  for (const m of messages) {
    const last = items.at(-1);
    if (m.activity) {
      // The project chat shows what the coordinator said and started, not how it looked things up.
      if (quiet) continue;
      if (last?.kind === "tools") last.ms.push(m);
      else items.push({ kind: "tools", ts: m.ts, ms: [m] });
    } else if (m.threadRef) {
      // Threads started together sit together, like one list.
      if (last?.kind === "cards") last.ms.push(m);
      else items.push({ kind: "cards", ts: m.ts, ms: [m] });
    } else items.push({ kind: "msg", ts: m.ts, m });
  }
  for (const d of decisions) items.push({ kind: "decision", ts: d.createdAt, d });
  return items.sort((a, b) => a.ts - b.ts);
}

export function MessageList({ state, send, thread, onSelect, openId }: {
  state: YouhanessState;
  send: Send;
  thread: Thread;
  onSelect: (id: string) => void;
  openId: string | null;
}) {
  const messages = useMemo(() => state.messages.filter((m) => m.threadId === thread.id), [state.messages, thread.id]);
  const decisions = useMemo(() => state.decisions.filter((d) => d.threadId === thread.id), [state.decisions, thread.id]);
  const approvals = state.approvals.filter((a) => a.threadId === thread.id);
  const outgoing = state.outbox.filter((o) => o.threadId === thread.id);
  const isCoord = thread.kind === "coordinator";
  const items = useMemo(() => buildItems(messages, decisions, isCoord), [messages, decisions, isCoord]);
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
  const total = virtualizer.getTotalSize();

  // Follow new output only while the person is at the bottom; scrolling up stops it.
  const [stuck, setStuck] = useState(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stuck) el.scrollTop = el.scrollHeight;
  }, [stuck, total, items.length, last?.text, approvals.length, outgoing.length]);
  useEffect(() => setStuck(true), [thread.id]);

  // Scrolling near the top loads the previous page and keeps the view where it was.
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const loading = useRef(false);
  const firstKey = items[0] ? itemKey(items[0]) : null;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && anchor.current) {
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
    }
    loading.current = false;
  }, [firstKey, hasOlder, state.historyReceived?.[thread.id]]);
  useEffect(() => {
    loading.current = false;
    anchor.current = null;
  }, [thread.id]);
  const maybeLoadOlder = (el: HTMLDivElement) => {
    if (!hasOlder || loading.current || el.scrollTop > 300) return;
    loading.current = true;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    setStuck(false);
    send({ type: "loadHistory", threadId: thread.id, before: messages[0]?.id, limit: 150 });
  };
  // A thread opened for the first time has only its last reply: load more until the view is full.
  useEffect(() => {
    const el = scroller.current;
    if (el && hasOlder && el.scrollHeight <= el.clientHeight + 300) maybeLoadOlder(el);
  }, [thread.id, hasOlder, messages.length]);

  return (
    <div className="scroll-area">
      <div
        className="messages"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          setStuck(el.scrollHeight - el.scrollTop - el.clientHeight < 60);
          maybeLoadOlder(el);
        }}
      >
        {thread.interrupted && (
          <div className="messages-inner">
            <div className="card interrupted">
              <div>앱이 다시 시작되어 이 {isCoord ? "대화" : "스레드"}의 작업이 멈췄습니다.</div>
              <button className="btn primary sm" onClick={() => send({ type: "resumeThread", threadId: thread.id })}>이어서 진행</button>
            </div>
          </div>
        )}
        {hasOlder && <div className="older-hint muted small">위로 스크롤하면 이전 대화를 불러옵니다</div>}
        {items.length === 0 && (
          <div className="empty-chat">
            <img className="empty-mark" src="/logo.svg" alt="" />
            <h2>{isCoord ? "무엇을 맡길까요?" : "곧 시작합니다"}</h2>
            <p>
              {isCoord
                ? "하고 싶은 일을 말하면 코디네이터가 일을 스레드로 나눠 동시에 진행합니다. 작업 중인 스레드에는 언제든 끼어들 수 있습니다."
                : "코디네이터가 이 스레드를 시작합니다. 여기서 직접 지시해도 됩니다."}
            </p>
          </div>
        )}
        <div className="virtual" style={{ height: total }}>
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
          {busy && !last?.partial && (
            <div className="thinking">
              <span className="spinner" /> {isCoord ? "생각 중" : "작업 중"}
            </div>
          )}
        </div>
      </div>
      {!stuck && (
        <button className="to-bottom" onClick={() => setStuck(true)} aria-label="최신 메시지로">
          <ArrowDown size={16} />
        </button>
      )}
    </div>
  );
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
      <div className="msg user">
        {m.attachments?.length ? <Attachments list={m.attachments} threadId={m.threadId} messageId={m.id} /> : null}
        <div className={`bubble ${m.cancelled ? "cancelled-input" : ""}`}><Markdown text={m.text} openLink={openLink} />{m.cancelled && <span className="muted small">취소한 지시</span>}</div>
        <MsgActions m={m} onEdit={() => editAgain(thread.id, m.text)} onFork={fork && (() => fork(true))} forkLabel="여기서 갈래: 이 메시지 앞까지 이어받은 새 스레드에서 고쳐 보내기" />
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
              <StateDot state={from.state} /> {from.title}
            </button>
          ) : (
            <b>코디네이터</b>
          )}
          <span className="muted">{m.author === "thread" ? "전달" : "지시"}</span>
        </div>
        <Markdown text={m.text} openLink={openLink} />
        {m.outputs?.length ? <OutputCards outputs={m.outputs} galleryThreadId={m.threadId} messageId={m.id} /> : null}
      </div>
    );
  }
  return (
    <div className="msg agent">
      <Markdown text={m.text} openLink={openLink} />
      {m.partial && <span className="caret" />}
      {m.outputs?.length ? <OutputCards outputs={m.outputs} galleryThreadId={m.threadId} messageId={m.id} /> : null}
      {!m.partial && <MsgActions m={m} onFork={fork && (() => fork(false))} forkLabel="여기서 갈래: 이 답까지 이어받은 새 스레드에서 다른 방법 시도" />}
    </div>
  );
}

const timeFmt = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const dateTimeFmt = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });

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
      <time dateTime={new Date(m.ts).toISOString()} title={dateTimeFmt.format(m.ts)}>{(today ? timeFmt : dateTimeFmt).format(m.ts)}</time>
      <button className="icon-btn" onClick={copy} aria-label="복사" title="복사">{copied ? <Check size={13} /> : <Copy size={13} />}</button>
      {onEdit && <button className="icon-btn" onClick={onEdit} aria-label="고쳐서 다시 보내기" title="고쳐서 다시 보내기"><Pencil size={13} /></button>}
      {onFork && <button className="icon-btn" onClick={onFork} aria-label={forkLabel} title={forkLabel}><GitFork size={13} /></button>}
    </div>
  );
}

/** A message on its way: shown at once, with what is holding it up. */
function OutgoingRow({ o, connected, send }: { o: Outgoing; connected: boolean; send: Send }) {
  const files = [...(o.cmd.uploads ?? []).map((u) => u.name), ...(o.files ?? []).map((f) => f.file.name)];
  const p = o.progress;
  const status =
    o.status === "failed" ? `보내지 못했습니다${o.error ? `: ${o.error}` : ""}`
    : o.status === "uploading" ? `파일 올리는 중${p ? ` ${formatBytes(p.loaded)} / ${formatBytes(p.total)} (${Math.floor((p.loaded / p.total) * 100)}%)` : ""}`
    : o.status === "waiting" || !connected ? "연결되면 보냅니다"
    : "보내는 중";
  return (
    <div className={`msg user outgoing ${o.status}`}>
      {files.length ? <div className="muted small">파일 {files.length}개: {files.join(", ")}</div> : null}
      <div className="bubble">{o.cmd.text}</div>
      {o.status === "uploading" && p ? <progress className="outgoing-bar" value={p.loaded} max={p.total} /> : null}
      <div className="outgoing-status small">
        {o.status !== "failed" && <span className="spinner" />}
        <span>{o.cmd.type === "spawnThread" ? `새 스레드 · ${status}` : status}</span>
        {o.status === "failed" && (
          <>
            <button className="link" onClick={() => send({ type: "retrySend", clientId: o.clientId })}>다시 보내기</button>
            <button className="link" onClick={() => send({ type: "dropSend", clientId: o.clientId })}>지우기</button>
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
          <div key={a.url}><FileCard file={attachmentFileView(a, threadId, `${messageId}:a${i}`)} /><p className="muted small">{HEIC_NOTE}</p><a className="btn sm" href={`${a.url}?download`}>원본 내려받기</a></div>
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
      setError(res.ok ? "이 브라우저에서 사진을 표시할 수 없습니다. 원본을 내려받아 열어 주세요." : await res.text());
    } catch { setError("파일을 불러오지 못했습니다. PC 연결을 확인해 주세요."); }
  };
  if (error) return <div><FileCard file={attachmentFileView(a, galleryThreadId, galleryKey)} /><p className="muted small">{error}</p><a className="btn sm" href={`${a.url}?download`}>원본 내려받기</a></div>;
  return <button className="attachment-img" onClick={() => openFile(attachmentFileView(a, galleryThreadId, galleryKey))} title={a.name}>
    <RetryImage src={src} alt={a.name} loading="lazy" onError={() => void failed()} />
  </button>;
}

function ThreadCard({ t, active, onSelect }: { t: Thread; active: boolean; onSelect: (id: string) => void }) {
  const cl = parseChecklist(t.checklist);
  return (
    <button className={`thread-card-inline ${active ? "active" : ""}`} onClick={() => onSelect(t.id)}>
      <StateDot state={t.state} />
      <span className="tc-title">{t.title}</span>
      <span className="tc-sub">
        {cl.current && t.state === "working" ? cl.current : STATE_LABEL[t.state]}
        {cl.steps.length > 0 && t.state !== "done" && ` · ${cl.done}/${cl.steps.length}`}
      </span>
      <ChevronRight size={15} className="tc-chev" />
    </button>
  );
}

/** A thread's report in the project chat: one quiet line; the coordinator's reply below it carries the gist. */
function ReportRow({ m, from, onSelect, openLink }: { m: Message; from: Thread | null; onSelect: (id: string) => void; openLink: (href: string) => boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`report ${open ? "open" : ""}`}>
      <div className="report-head">
        <button className="report-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <ChevronRight size={13} className="chev" />
          <span className="report-label">{from ? from.title : "스레드"}</span>
          <span className="report-kind">보고</span>
          {!open && <span className="report-peek">{peek(m.text)}</span>}
        </button>
        {from && (
          <button className="report-open" onClick={() => onSelect(from.id)}>스레드 열기</button>
        )}
      </div>
      {m.outputs?.length ? <OutputCards outputs={m.outputs} galleryThreadId={m.threadId} messageId={m.id} /> : null}
      {open && (
        <div className="report-body">
          <Markdown text={m.text} openLink={openLink} />
        </div>
      )}
    </div>
  );
}

/** The report as one line, without the "done." opener most reports start with. */
const peek = (text: string) => text.replace(/\s+/g, " ").trim().replace(/^(조사|작업)?\s*완료[.:]?\s*/, "");

const TOOL_META: Record<string, { icon: typeof Terminal; unit: (n: number) => string }> = {
  command: { icon: Terminal, unit: (n) => `명령 ${n}개 실행` },
  fileChange: { icon: FilePen, unit: (n) => `파일 변경 ${n}건` },
  webSearch: { icon: Globe, unit: (n) => `웹 검색 ${n}번` },
  tool: { icon: Hammer, unit: (n) => `도구 ${n}번 사용` },
  reasoning: { icon: Brain, unit: (n) => `생각 ${n}번` },
  plan: { icon: ListChecks, unit: () => "계획" },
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
        {running ? <span className="spinner" /> : <ChevronRight size={14} className="chev" />}
        <span>{summary}</span>
        {failed > 0 && <span className="tools-failed">실패 {failed}</span>}
      </button>
      {open && (
        <div className="tools-list">
          {ms.map((m) => <ToolRow key={m.id} a={m.activity!} />)}
        </div>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = { completed: "완료", failed: "실패", declined: "거절됨", inProgress: "진행 중" };

/** One tool call; with a detail (output, diff, result, reasoning), it opens to show it. */
function ToolRow({ a }: { a: NonNullable<Message["activity"]> }) {
  const [open, setOpen] = useState(false);
  const Icon = (TOOL_META[a.kind] ?? TOOL_META.tool!).icon;
  const head = (
    <>
      <Icon size={13} />
      <code>{a.summary || "웹 검색"}</code>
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
              {d.recommended === i && <span className="badge">추천</span>}
            </span>
            {d.consequences?.[i] && <span className="option-detail">{d.consequences[i]}</span>}
          </button>
        ))}
      </div>
      {d.reason && d.recommended !== null && <div className="muted small">추천 이유: {d.reason}</div>}
      {d.answer && <div className="muted small">글로 답함: {d.answer}</div>}
      {d.withdrawn && !answered && <div className="muted small">스레드가 이 질문을 거두었습니다.</div>}
      {!closed && (writing ? (
        <form className="decline-row" onSubmit={(e) => (e.preventDefault(), text.trim() && send({ type: "answerDecision", id: d.id, text: text.trim() }))}>
          <input autoFocus className="input" placeholder="선택지 대신 글로 답하기" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn primary sm" type="submit" disabled={!text.trim()}>보내기</button>
          <button className="btn sm" type="button" onClick={() => setWriting(false)}>취소</button>
        </form>
      ) : (
        <button className="link small" onClick={() => setWriting(true)}>글로 답하기</button>
      ))}
    </div>
  );
}

const APPROVAL_TITLE: Record<Approval["kind"], string> = {
  command: "이 명령을 실행해도 될까요?",
  fileChange: "이 파일을 바꿔도 될까요?",
  mcpTool: "이 MCP 도구를 실행해도 될까요?",
  permissions: "권한을 더 줘도 될까요?",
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
        <div className="card-title">{title ?? (a.url ? "MCP 서버가 웹 페이지에서 할 일이 있습니다" : "MCP 서버가 정보를 묻습니다")}</div>
        <div className="approval-message">{a.summary}</div>
        {a.reason && <div className="muted">{a.reason}</div>}
        {a.url && (
          <div className="muted small">
            <a href={a.url} target="_blank" rel="noreferrer">페이지 열기</a> 그 페이지에서 끝낸 뒤 "끝냈습니다"를 누르세요. 휴대폰이나 다른 PC에서 열어도 됩니다.
          </div>
        )}
        {!!a.form?.length && (
          <div className="elicit-form">
            {a.form.map((f) => <FormInput key={f.name} f={f} value={values[f.name]} set={(v) => setValues((o) => ({ ...o, [f.name]: v }))} />)}
          </div>
        )}
        {declining ? (
          <form className="decline-row" onSubmit={(e) => (e.preventDefault(), decline())}>
            <input autoFocus className="input" placeholder="거절하는 이유 (비워 두어도 됩니다)" value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn danger sm" type="submit">거절</button>
            <button className="btn sm" type="button" onClick={() => setDeclining(false)}>취소</button>
          </form>
        ) : (
          <div className="options">
            <button className="btn primary sm" disabled={missing.length > 0} title={missing.length ? `채워야 할 칸: ${missing.map((f) => f.label).join(", ")}` : undefined} onClick={() => send({ type: "resolveApproval", id: a.id, decision: "accept", ...(a.form?.length ? { content: values } : {}) })}>
              {a.url ? "끝냈습니다" : "보내기"}
            </button>
            <button className="btn danger sm" onClick={() => setDeclining(true)}>거절…</button>
            <button className="btn sm" onClick={() => send({ type: "resolveApproval", id: a.id, decision: "cancel" })}>나중에</button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="card approval">
      <div className="card-title">{title ?? APPROVAL_TITLE[a.kind]}</div>
      <code className="block">{a.summary}</code>
      {a.cwd && <div className="muted small">폴더: {a.cwd}</div>}
      {a.reason && <div className="muted">이유: {a.reason}</div>}
      {patch && (
        <div className="approval-diff">
          <Diff patch={patch} truncated={!!a.changes?.some((c) => c.cut)} />
        </div>
      )}
      {declining ? (
        <form className="decline-row" onSubmit={(e) => (e.preventDefault(), decline())}>
          <input autoFocus className="input" placeholder="거부하는 이유나 대신 할 일 (비워 두어도 됩니다)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn danger sm" type="submit">거부</button>
          <button className="btn sm" type="button" onClick={() => setDeclining(false)}>취소</button>
        </form>
      ) : (
        <div className="options">
          <button className="btn primary sm" onClick={() => send({ type: "resolveApproval", id: a.id, decision: "accept" })}>허용</button>
          <button className="btn sm" onClick={() => send({ type: "resolveApproval", id: a.id, decision: "acceptForSession" })}>이 스레드에서 항상 허용</button>
          {a.allow && (
            <button className="btn sm" title="이 프로젝트의 모든 스레드가 묻지 않습니다. 프로젝트 설정에서 지울 수 있습니다." onClick={() => send({ type: "resolveApproval", id: a.id, decision: "acceptForProject" })}>
              프로젝트에서 항상 허용: {a.allow.label}
            </button>
          )}
          <button className="btn danger sm" onClick={() => setDeclining(true)}>거부…</button>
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
          <option value="">고르세요</option>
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
      const body = c.kind === "add" ? c.diff.split("\n").map((l) => `+${l}`).join("\n") : c.kind === "delete" ? "-(파일 삭제)" : c.diff;
      return `diff --git a/${c.path} b/${c.path}\n${body}`;
    })
    .join("\n");
}
