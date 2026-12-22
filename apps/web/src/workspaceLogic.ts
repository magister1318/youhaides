import { t as translate } from "./i18n/index.ts";
import { rearmTags } from "../../../packages/core/src/messageTags.ts";
import type { Decision, LibraryItem, PendingInput, SavedPrompt, Snapshot, Thread, ThreadState } from "../../../packages/core/src/types.ts";

export function filterPrompts(prompts: readonly SavedPrompt[], projectId: string, query: string): SavedPrompt[] {
  const q = query.trim().toLocaleLowerCase();
  return prompts.filter((p) => (!p.projectId || p.projectId === projectId) && `${p.title}\n${p.body}`.toLocaleLowerCase().includes(q)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export function insertPrompt(text: string, body: string, start: number, end = start) {
  return { text: text.slice(0, start) + body + text.slice(end), cursor: start + body.length };
}

export function opensPromptPicker(previous: string, next: string, prompts: readonly SavedPrompt[], projectId: string): boolean {
  return previous === "" && next === "/" && filterPrompts(prompts, projectId, "").length > 0;
}

export function queuedInputPreview(input: PendingInput): string {
  return input.userText ?? rearmTags(input.text.replace(/^<message[^>]*>\n?|\n?<\/message>$/g, ""));
}

export function sortThreads(a: Thread, b: Thread): number {
  const pinOrder = (a.pinnedAt || Infinity) - (b.pinnedAt || Infinity);
  return pinOrder || b.createdAt - a.createdAt || a.id.localeCompare(b.id);
}

/** What a thread is doing or needs, as every screen names it. `decision` and `approval` wait for the person. */
export type ThreadStatus = ThreadState | "decision" | "approval";
type Asks = Pick<Snapshot, "approvals" | "decisions">;

export const isOpenDecision = (d: Decision): boolean => d.chosen === null && !d.answer && !d.withdrawn;

/** The threads that wait for the person's answer. */
export function waitingThreads(s: Asks): Map<string, "decision" | "approval"> {
  const out = new Map<string, "decision" | "approval">();
  for (const d of s.decisions) if (isOpenDecision(d)) out.set(d.threadId, "decision");
  // An approval stops the turn right now, so it is named first.
  for (const a of s.approvals) out.set(a.threadId, "approval");
  return out;
}

export function statusLabel(status: ThreadStatus): string {
  switch (status) {
    case "decision": return translate("status.decision");
    case "approval": return translate("status.approval");
    case "blocked": return translate("ui.needs_attention");
    case "failed": return translate("conversation.failed");
    case "working": return translate("conversation.working");
    case "review": return translate("threadList.in_review");
    case "done": return translate("conversation.done");
    case "idle": return translate("ui.waiting");
  }
}

/** Board sections, top to bottom: first what stays stopped until the person acts. */
export const BOARD_GROUPS = ["failed", "decision", "approval", "blocked", "working", "review", "idle", "done"] as const satisfies readonly ThreadStatus[];
export type BoardGroup = (typeof BOARD_GROUPS)[number];
export const boardGroupLabel = (group: BoardGroup): string => (group === "done" ? translate("workspaceLogic.recently_completed") : statusLabel(group));
export function boardRows(state: Snapshot, now: number, projectId = "") {
  const rows = BOARD_GROUPS.map(group => ({ group, threads: [] as Thread[] }));
  for (const thread of state.threads) {
    if (projectId && thread.projectId !== projectId) continue;
    const status = boardGroup(state, thread, now);
    rows.find(row => row.group === status)?.threads.push(thread);
  }
  for (const row of rows) {
    row.threads.sort((a, b) => (b.stateSince ?? b.updatedAt) - (a.stateSince ?? a.updatedAt));
  }
  return rows;
}

export function boardGroup(s: Snapshot, t: Thread, now: number): BoardGroup | null {
  if (t.archived || t.kind === "coordinator" || s.projects.some((p) => p.coordinatorThreadId === t.id)) return null;
  const asks = waitingThreads(s).get(t.id);
  if (asks) return asks;
  const project = s.projects.find((p) => p.id === t.projectId);
  const runnerId = t.runnerId ?? project?.runnerId;
  const online = runnerId ? s.runners.some((r) => r.id === runnerId && r.online) : s.runners.some((r) => r.online);
  if (t.pendingInputs?.length && (!online || !t.activeTurnId)) return "idle";
  if (t.state === "working" || t.activeTurnId) return "working";
  if (t.state === "review" || t.state === "failed" || t.state === "blocked") return t.state;
  // Codex also returns a completed conversation to idle without an explicit done tool call.
  if ((t.state === "done" || (t.state === "idle" && latestReply(s, t.id))) && now - (t.stateSince ?? t.updatedAt) <= 86400_000) return "done";
  if (t.pendingInputs?.length) return "idle";
  return null;
}

export function latestReply(s: Snapshot, threadId: string): string {
  const replies = s.messages.filter((m) => m.threadId === threadId && (m.author === "agent" || m.author === "coordinator") && !m.activity).sort((a, b) => b.ts - a.ts);
  for (const reply of replies) {
    const text = replyPreview(reply.text);
    if (text) return text;
  }
  return "";
}

/** Board snippets contain readable prose, never transport metadata or Markdown controls. */
export function replyPreview(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(decision|wake|pr-event|system-reminder|internal)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s*::[a-z][\w-]*(?:\[[^\n]*\])?(?:\{[^\n]*\})?\s*$/gim, "")
    .replace(/^\s*(?:`{3,}|~{3,})[^\n]*$/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)|\[([^\]]+)\]\([^)]*\)/g, "$1$2")
    .replace(/^\s*\[[^\]]+\]:\s+\S+.*$/gm, "")
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+*]\s+(?:\[[ xX]\]\s*)?|\d+[.)]\s+)/gm, "")
    .replace(/\\([\\`*_{}\[\]()#+.!>~-])/g, "$1")
    .replace(/[*_`~]/g, "")
    .split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).at(-1) ?? "";
}

export function matchesQuery(query: string, ...values: (string | undefined)[]) {
  const term = query.trim().toLowerCase();
  return !term || values.some(value => typeof value === "string" && value.toLowerCase().includes(term));
}

export function libraryRows(items: LibraryItem[], keys: string[], pinnedOnly: boolean) {
  const ranks = new Map(keys.map((key, index) => [key, index]));
  const rank = (item: LibraryItem) => ranks.get(item.url) ?? keys.length;
  return items.filter(item => !pinnedOnly || ranks.has(item.url)).sort((a, b) => rank(a) - rank(b));
}

export function finishedWorker(t: Thread) {
  return t.kind === "worker" && !t.archived && t.state === "done" && !t.activeTurnId && !!t.completion;
}

export function unseenCompletion(t: Thread) {
  return finishedWorker(t) && !t.completion?.seen;
}
