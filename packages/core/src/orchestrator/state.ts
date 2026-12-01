import type { RateLimitSnapshot, RateLimitWindow } from "../codex/protocol.ts";
import { type DynamicToolCallResponse } from "../codex/protocol.ts";
import type { Author, Message, ModelChoice, SearchHit, Snapshot, Thread, ThreadState, UiEvent, UsageWindow } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { CHAT_PAGE, HISTORY_PAGE, id, PROBLEM, Runner } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'addMessage'
  | 'approvals'
  | 'emit'
  | 'emitUi'
  | 'mustThread'
  | 'opts'
  | 'problems'
  | 'promptsChanged'
  | 'runners'
  | 'settings'
  | 'store'
  | 'taken'
  | 'toolResults'
  | 'touchThread'
>;

/**
   * Everything a page needs to start. Messages come only for project chats; of a thread, just
   * its last reply (for unread marks), and the rest loads when the thread is opened, so
   * connecting stays quick however much has been said.
   */
export function snapshot(ctx: Context): Snapshot {
  const messages: Message[] = [];
  const olderMessages: string[] = [];
  for (const t of ctx.store.threads) {
    if (ctx.opts.hub || t.kind === "coordinator") {
      const page = ctx.store.page(t.id, ctx.opts.hub ? 50 : CHAT_PAGE);
      messages.push(...page.messages);
      const reply = [...ctx.store.messagesOf(t.id)].reverse().find((m) => m.author === "agent" && !m.activity && !!m.text);
      if (reply && !page.messages.some((m) => m.id === reply.id)) messages.push(reply);
      if (page.hasMore) olderMessages.push(t.id);
      continue;
    }
    const all = ctx.store.messagesOf(t.id);
    let last: Message | undefined;
    for (let i = all.length - 1; i >= 0 && !last; i--) {
      const m = all[i]!;
      if (m.author !== "user" && !m.activity && !m.partial && m.text) last = m;
    }
    if (last) messages.push(last);
    if (all.length > (last ? 1 : 0)) olderMessages.push(t.id);
  }
  return {
    runners: [...ctx.runners.values()].map((r) => r.info),
    hub: ctx.opts.hub || undefined,
    projects: [...ctx.store.projects],
    threads: [...ctx.store.threads],
    messages,
    approvals: [...ctx.approvals.values()].map(({ rpcId, stateBefore, runnerId, params, instance, ...a }) => a),
    decisions: [...ctx.store.decisions],
    olderMessages,
    savedPrompts: [...ctx.store.prompts],
  };
}

/** Older messages of a thread, for scrolling back. */
export function history(ctx: Context, threadId: string, beforeId?: string, limit = HISTORY_PAGE): { messages: Message[]; hasMore: boolean } {
  return ctx.store.page(threadId, limit, beforeId);
}

export function fileHistory(ctx: Context, threadId: string, beforeId?: string, limit = 30) {
  ctx.mustThread(threadId);
  const page = ctx.store.page(threadId, Math.min(50, limit), beforeId, "files");
  // Gallery metadata only; old conversation text never travels with this query.
  return { ...page, messages: page.messages.map(({ id, threadId, ts, author, attachments, outputs }) => ({ id, threadId, ts, author, text: "", attachments, outputs })) };
}

export function savePrompt(ctx: Context, input: { id?: string; title: string; body: string; projectId?: string }): void {
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 200) throw new Error("제목은 1~200자로 적어 주세요.");
  if (typeof input.body !== "string" || !input.body.trim() || input.body.length > 20_000) throw new Error("내용은 1~20,000자로 적어 주세요.");
  if (input.projectId && !ctx.store.project(input.projectId)) throw new Error("프로젝트를 찾을 수 없습니다.");
  const old = input.id ? ctx.store.prompts.find((p) => p.id === input.id) : undefined;
  if (input.id && !old) throw new Error("저장한 프롬프트를 찾을 수 없습니다.");
  if (!old && ctx.store.prompts.length >= 200) throw new Error("프롬프트는 200개까지 저장할 수 있습니다.");
  ctx.store.savePrompt({ id: old?.id ?? id("prompt"), title: input.title.trim(), body: input.body, projectId: input.projectId || undefined, order: old?.order ?? Math.max(-1, ...ctx.store.prompts.map((p) => p.order ?? 0)) + 1 });
  ctx.promptsChanged();
}

export function deletePrompt(ctx: Context, promptId: string): void { ctx.store.removePrompt(promptId); ctx.promptsChanged(); }

export function reorderPrompts(ctx: Context, ids: string[]): void {
  if (!Array.isArray(ids) || ids.length !== ctx.store.prompts.length || new Set(ids).size !== ids.length || ids.some((v) => !ctx.store.prompts.some((p) => p.id === v))) throw new Error("목록이 바뀌었습니다. 다시 정렬해 주세요.");
  ids.forEach((v, order) => { const p = ctx.store.prompts.find((p) => p.id === v)!; if (p.order !== order) ctx.store.savePrompt({ ...p, order }); });
  ctx.promptsChanged();
}

export function promptsChanged(ctx: Context): void {
  ctx.store.flush();
  ctx.emitUi({ type: "savedPrompts", prompts: [...ctx.store.prompts] });
}

/**
   * Every file of a project in one list, newest first: what threads handed over, what the person
   * attached, and the shared folder.
   */
  /** Messages whose text has `q` (ignoring case), newest first; what the person and the threads said, not tool rows. */
export function search(ctx: Context, q: string, limit = 30): SearchHit[] {
  const needle = q.trim().toLowerCase();
  if (needle.length < 2) return [];
  const hits: SearchHit[] = [];
  for (const m of ctx.store.search(needle, limit)) {
    if (!ctx.store.thread(m.threadId)) continue;
    const at = m.text.toLowerCase().indexOf(needle);
    const from = Math.max(0, at - 40);
    const snippet = `${from ? "…" : ""}${m.text.slice(from, at + needle.length + 80).replace(/[*`#>]+/g, "").replace(/\s+/g, " ")}`;
    hits.push({ threadId: m.threadId, messageId: m.id, author: m.author, snippet, ts: m.ts });
  }
  return hits.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

// ─────────────────────────────── helpers ───────────────────────────────

  /** Whether a message the page sent with this id is already in the thread. */
export function arrived(ctx: Context, threadId: string, clientId: string | undefined): boolean {
  if (!clientId) return false;
  if (ctx.taken.has(clientId)) return true;
  return ctx.store.hasClientId(threadId, clientId);
}

export async function taking<T>(ctx: Context, clientId: string | undefined, f: () => Promise<T>): Promise<T> {
  if (!clientId) return f();
  ctx.taken.add(clientId);
  try {
    return await f();
  } finally {
    ctx.taken.delete(clientId);
  }
}

export function rememberToolResult(ctx: Context, callId: string, answer: DynamicToolCallResponse): void {
  if (!callId || ctx.toolResults.has(callId)) return;
  ctx.toolResults.set(callId, answer);
  while (ctx.toolResults.size > 200) ctx.toolResults.delete(ctx.toolResults.keys().next().value!);
  ctx.settings.set("tools.recent", [...ctx.toolResults]);
}

export function agentAuthor(ctx: Context, thread: Thread): Author {
  return thread.kind === "coordinator" ? "coordinator" : "agent";
}

/** The project's default model for this kind of thread. A thread's own choice wins over it. */
export function projectDefault(ctx: Context, thread: Thread): ModelChoice {
  const d = ctx.store.project(thread.projectId)?.defaults;
  return (thread.kind === "coordinator" ? d?.coordinator : d?.thread) ?? { model: null, effort: null };
}

export function applyUsage(ctx: Context, runner: Runner, snap: RateLimitSnapshot | null | undefined): void {
  if (!snap) return;
  const account = runner.info.account;
  const win = (w: RateLimitWindow | null | undefined): UsageWindow | null =>
    w ? { usedPercent: w.usedPercent, windowMins: w.windowDurationMins, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null } : null;
  // Updates are sparse: a missing window keeps the last known value.
  const prev = account.usage;
  account.usage = { primary: win(snap.primary) ?? prev?.primary ?? null, secondary: win(snap.secondary) ?? prev?.secondary ?? null };
  ctx.emitUi({ type: "runner", runner: runner.info });
}

export function mustThread(ctx: Context, threadId: string): Thread {
  const t = ctx.store.thread(threadId);
  if (!t) throw new Error(`스레드를 찾을 수 없습니다 (${threadId}). 지워졌을 수 있습니다.`);
  return t;
}

export function addMessage(ctx: Context, threadId: string, author: Author, text: string, extra: Partial<Message> = {}): Message {
  const m: Message = { id: extra.id ?? id("msg"), threadId, author, text, ts: Date.now(), ...extra };
  if (author === "system" && PROBLEM.test(text)) {
    ctx.problems.push({ ts: m.ts, threadId, text });
    if (ctx.problems.length > 200) ctx.problems.shift();
  }
  ctx.store.addMessage(m);
  ctx.emitUi({ type: "message", message: m });
  return m;
}

export function updateMessage(ctx: Context, m: Message, patch: Partial<Message>): void {
  Object.assign(m, patch);
  if (patch.partial === false) delete m.partial;
  ctx.store.touchMessage(m);
  ctx.emitUi({ type: "message", message: m });
}

export function setState(ctx: Context, thread: Thread, state: ThreadState): void {
  if (thread.state !== state) thread.stateSince = Date.now();
  thread.state = state;
  ctx.touchThread(thread);
}

/** Codex summarized the start of the conversation to make room; the thread may forget details. */
export function noteCompaction(ctx: Context, thread: Thread): void {
  const now = Date.now();
  // The item and the older notification both report one compaction.
  if (thread.context?.compactedAt && now - thread.context.compactedAt < 10_000) return;
  thread.context = { used: 0, window: null, ...thread.context, compactions: (thread.context?.compactions ?? 0) + 1, compactedAt: now };
  ctx.touchThread(thread);
  if (thread.kind === "worker") ctx.addMessage(thread.id, "system", "대화가 길어져 Codex가 앞부분을 요약했습니다. 오래전에 말한 세부 사항은 다시 알려 주는 것이 좋습니다.");
}

export function touchThread(ctx: Context, thread: Thread): void {
  thread.updatedAt = Date.now();
  ctx.store.touch();
  ctx.emitUi({ type: "thread", thread });
}

export function emitUi(ctx: Context, e: UiEvent): void {
  ctx.emit("event", e);
}
