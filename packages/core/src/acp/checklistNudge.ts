// Claude tends to keep working through several steps without calling
// update_checklist, so the thread's checklist looks frozen while work goes on.
// The runner counts top-level tool calls since the last checklist update and,
// once enough work has piled up, attaches a short reminder to the next tool
// result through Claude Code's PostToolUse hook.

/** Both must be exceeded: a quick burst of calls or a single long wait is one step. */
export const checklistLimits = { ms: 5 * 60_000, tools: 10 };

export type ChecklistWatch = { since: number; tools: number };

export const isChecklistTool = (name: string) => /^mcp__.+__update_checklist$/.test(name);

export function watchChecklist(now: number): ChecklistWatch {
  return { since: now, tools: 0 };
}

/** Records one top-level tool call. */
export function noteTool(w: ChecklistWatch, name: string, now: number) {
  if (isChecklistTool(name)) { w.since = now; w.tools = 0; }
  else w.tools++;
}

/**
 * Returns the reminder to attach after a tool result, or null. After a reminder
 * the counters restart, so a step that really is long hears it again only after
 * the same amount of further work.
 */
export function checklistNudge(w: ChecklistWatch, toolName: string, now: number): string | null {
  if (isChecklistTool(toolName)) return null;
  const elapsed = now - w.since;
  if (elapsed < checklistLimits.ms || w.tools < checklistLimits.tools) return null;
  const mins = Math.floor(elapsed / 60_000), tools = w.tools;
  w.since = now; w.tools = 0;
  return `Youhaness: 진행 목차가 ${mins}분째(다른 도구 ${tools}회) 그대로입니다. ` +
    "그사이 단계가 끝났거나 바뀌었다면 지금 update_checklist로 목차를 갱신하세요. " +
    "같은 단계를 계속 진행 중이라면 이 안내는 무시하고 하던 일을 이어가세요.";
}
