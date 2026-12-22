import { t as translate } from "./i18n/index.ts";
import { rearmTags } from "../../../packages/core/src/messageTags.ts";
import type { LibraryItem, PendingInput, SavedPrompt, Snapshot, Thread } from "../../../packages/core/src/types.ts";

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

export const boardGroups = () => [translate("workspaceLogic.awaiting_approval"), translate("conversation.working"), translate("threadList.in_review"), translate("ui.waiting"), translate("workspaceLogic.recently_completed")] as const;
export type BoardGroup = ReturnType<typeof boardGroups>[number];
export function boardRows(state: Snapshot, now: number, projectId = "") {
  const rows = boardGroups().map(group => ({ group, threads: [] as Thread[] }));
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
  if (s.approvals.some((a) => a.threadId === t.id) || s.decisions.some((d) => d.threadId === t.id && d.chosen === null && !d.answer && !d.withdrawn)) return translate("workspaceLogic.awaiting_approval");
  const project = s.projects.find((p) => p.id === t.projectId);
  const runnerId = t.runnerId ?? project?.runnerId;
  const online = runnerId ? s.runners.some((r) => r.id === runnerId && r.online) : s.runners.some((r) => r.online);
  if (t.pendingInputs?.length && (!online || !t.activeTurnId)) return translate("ui.waiting");
  if (t.state === "working" || t.activeTurnId) return translate("conversation.working");
  if (t.state === "review" || t.state === "failed") return translate("threadList.in_review");
  // Codex also returns a completed conversation to idle without an explicit done tool call.
  if ((t.state === "done" || (t.state === "idle" && latestReply(s, t.id))) && now - (t.stateSince ?? t.updatedAt) <= 86400_000) return translate("workspaceLogic.recently_completed");
  if (t.pendingInputs?.length) return translate("ui.waiting");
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
