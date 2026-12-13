import type { ThreadItem } from "../codex/protocol.ts";
import type { IncomingNotification } from "../codex/rpc.ts";
import type { AcpContentBlock, AcpSessionUpdate, AcpToolCall, AcpToolCallContent } from "./protocol.ts";

const EDIT_TOOLS = new Set([
  "write_file",
  "edit_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file",
  "patch_file",
]);

/** Maps ACP tool statuses onto Youhaness's Codex-compatible status vocabulary. */
export function normalizeAcpStatus(status: string | undefined): string {
  switch (status) {
    case "pending":
    case "in_progress":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    default:
      return status ?? "inProgress";
  }
}

/** Synthesizes a compact unified diff hunk from ACP's `oldText` / `newText` diff content. */
export function buildUnifiedDiff(oldText: string | null | undefined, newText: string): string {
  const newLines = newText.length ? newText.split(/\r?\n/) : [];
  if (oldText == null) {
    if (!newLines.length) return "";
    return [`@@ -0,0 +1,${newLines.length} @@`, ...newLines.map((l) => `+${l}`)].join("\n");
  }
  const oldLines = oldText.length ? oldText.split(/\r?\n/) : [];
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }
  const removed = oldLines.slice(start, oldEnd + 1);
  const added = newLines.slice(start, newEnd + 1);
  if (!removed.length && !added.length) return "";
  const ctxBefore = oldLines.slice(Math.max(0, start - 2), start);
  const ctxAfter = oldLines.slice(oldEnd + 1, Math.min(oldLines.length, oldEnd + 3));
  const oldStart = Math.max(1, start - ctxBefore.length + 1);
  const newStart = oldStart;
  const oldCount = ctxBefore.length + removed.length + ctxAfter.length;
  const newCount = ctxBefore.length + added.length + ctxAfter.length;
  return [
    `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
    ...ctxBefore.map((l) => ` ${l}`),
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    ...ctxAfter.map((l) => ` ${l}`),
  ].join("\n");
}

function toMcpBlock(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "content" && obj.content && typeof obj.content === "object") {
    return toMcpBlock(obj.content);
  }
  if (obj.type === "text" && typeof obj.text === "string") {
    return { type: "text", text: obj.text };
  }
  if (obj.type === "image" && typeof obj.data === "string") {
    const mimeType = typeof obj.mimeType === "string" ? obj.mimeType
      : typeof obj.mime_type === "string" ? obj.mime_type
      : typeof obj.mediaType === "string" ? obj.mediaType
      : "image/png";
    return { type: "image", data: obj.data, mimeType };
  }
  return null;
}

function sanitizeJsonText(raw: unknown): string {
  return JSON.stringify(raw, (k, v) => (k === "data" && typeof v === "string" && v.length > 256 ? `[base64 ${v.length} chars]` : v), 2);
}

/** Extracts structured MCP content blocks (text + image) from ACP `tool_call` content / rawOutput. */
export function extractAcpMcpResult(
  content: AcpToolCallContent[] | undefined,
  rawOutput: unknown,
): { content: Array<Record<string, unknown>>; structuredContent?: unknown } | null {
  const blocks: Array<Record<string, unknown>> = [];
  for (const c of content ?? []) {
    const b = toMcpBlock(c);
    if (b) blocks.push(b);
  }
  let structuredContent: unknown;
  if (rawOutput !== undefined && rawOutput !== null) {
    let parsed: unknown = rawOutput;
    if (typeof rawOutput === "string") {
      const trimmed = rawOutput.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try { parsed = JSON.parse(trimmed); } catch { /* keep raw string */ }
      }
    }
    if (Array.isArray(parsed)) {
      const extra = parsed.map(toMcpBlock).filter((b): b is Record<string, unknown> => !!b);
      if (extra.length && !blocks.length) blocks.push(...extra);
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (obj.structuredContent !== undefined) structuredContent = obj.structuredContent;
      if (Array.isArray(obj.content)) {
        const extra = obj.content.map(toMcpBlock).filter((b): b is Record<string, unknown> => !!b);
        if (extra.length && !blocks.length) blocks.push(...extra);
      } else if (!blocks.length) {
        const direct = toMcpBlock(obj);
        if (direct) blocks.push(direct);
        else {
          const text = obj.output ?? obj.stdout ?? obj.text ?? obj.message;
          blocks.push({ type: "text", text: typeof text === "string" ? text : sanitizeJsonText(obj) });
        }
      }
    } else if (!blocks.length) {
      const str = String(rawOutput).trim();
      if (str) blocks.push({ type: "text", text: str });
    }
  }
  if (!blocks.length && structuredContent === undefined) return null;
  return { content: blocks, ...(structuredContent !== undefined ? { structuredContent } : {}) };
}

export function extractAcpOutput(content: AcpToolCallContent[] | undefined, rawOutput: unknown): string | null {
  const parts: string[] = [];
  for (const c of content ?? []) {
    if (c.type === "content" && c.content && typeof c.content === "object" && (c.content as any).type === "text" && typeof (c.content as any).text === "string") {
      parts.push((c.content as any).text);
    }
  }
  if (!parts.length && rawOutput !== undefined && rawOutput !== null) {
    if (typeof rawOutput === "string") parts.push(rawOutput);
    else if (typeof rawOutput === "object") {
      const obj = rawOutput as Record<string, unknown>;
      const text = obj.output ?? obj.stdout ?? obj.text ?? obj.message;
      if (typeof text === "string") parts.push(text);
      else parts.push(sanitizeJsonText(rawOutput));
    } else {
      parts.push(String(rawOutput));
    }
  }
  const joined = parts.join("\n").trim();
  return joined || null;
}

export function isAcpFileEdit(tc: AcpToolCall): boolean {
  if (tc.kind === "edit" || tc.kind === "delete" || tc.kind === "move") return true;
  if (tc.name && EDIT_TOOLS.has(tc.name)) return true;
  if (tc.content?.some((c) => c.type === "diff")) return true;
  return false;
}

export function isAcpMcpCall(tc: AcpToolCall): boolean {
  if (tc.name === "call_mcp_tool") return true;
  const input = tc.rawInput;
  return !!(input && typeof input.ServerName === "string" && typeof input.ToolName === "string");
}

export function acpMcpServerName(tc: AcpToolCall): string | null {
  const input = tc.rawInput;
  const raw = input?.ServerName ?? input?.server;
  return typeof raw === "string" && raw ? raw : null;
}

export function isAcpCommand(tc: AcpToolCall): boolean {
  // Real `agy` emits `call_mcp_tool` with `kind: "execute"`, so exclude MCP calls explicitly.
  if (isAcpMcpCall(tc)) return false;
  return tc.name === "run_command" || tc.kind === "execute";
}

export function acpCommandText(tc: AcpToolCall): string {
  const input = tc.rawInput;
  const raw = input?.CommandLine ?? input?.command ?? input?.cmd;
  if (typeof raw === "string" && raw.trim()) return raw;
  return tc.title ?? tc.name ?? "";
}

export function acpFileChanges(tc: AcpToolCall): Array<{ path: string; kind: { type: string }; diff: string }> {
  const diffs = (tc.content ?? []).filter((c): c is { type: "diff"; path: string; newText: string; oldText?: string | null } => c.type === "diff" && typeof (c as any).path === "string");
  if (diffs.length) {
    return diffs.map((d) => ({
      path: d.path,
      kind: { type: tc.kind === "delete" ? "delete" : d.oldText == null ? "add" : "update" },
      diff: buildUnifiedDiff(d.oldText, d.newText ?? ""),
    }));
  }
  const paths = new Set<string>();
  for (const loc of tc.locations ?? []) if (loc?.path) paths.add(loc.path);
  const input = tc.rawInput;
  const inputPath = input?.Path ?? input?.TargetFile ?? input?.path ?? input?.filePath;
  if (typeof inputPath === "string" && inputPath) paths.add(inputPath);
  const kindType = tc.kind === "delete" ? "delete" : tc.name === "write_file" ? "add" : "update";
  const newContent = typeof input?.Content === "string" ? input.Content : typeof input?.CodeContent === "string" ? input.CodeContent : undefined;
  return [...paths].map((path) => ({
    path,
    kind: { type: kindType },
    diff: kindType === "add" && newContent !== undefined ? buildUnifiedDiff(null, newContent) : "",
  }));
}

/** Converts a merged ACP `tool_call` / `tool_call_update` into Youhaness's internal `ThreadItem` shape. */
export function mapAcpToolCallToItem(tc: AcpToolCall): ThreadItem {
  const status = normalizeAcpStatus(tc.status);
  const acpMeta = {
    ...(tc.kind ? { acpKind: tc.kind } : {}),
    ...(tc.name ? { acpName: tc.name } : {}),
  };
  if (isAcpMcpCall(tc)) {
    const input = tc.rawInput ?? {};
    const server = String(input.ServerName ?? input.server ?? "mcp");
    const tool = String(input.ToolName ?? input.tool ?? tc.name ?? "");
    const args = input.Arguments ?? input.arguments ?? {};
    const mcpResult = status === "failed" ? null : extractAcpMcpResult(tc.content, tc.rawOutput);
    const errText = status === "failed" ? extractAcpOutput(tc.content, tc.rawOutput) : null;
    return {
      type: "mcpToolCall",
      id: tc.toolCallId,
      server,
      tool,
      status,
      arguments: args,
      result: mcpResult,
      error: status === "failed" ? { message: errText ?? "MCP tool failed" } : null,
      ...acpMeta,
    };
  }
  if (isAcpCommand(tc)) {
    const out = tc.rawOutput as Record<string, unknown> | undefined;
    const exitCode = typeof out?.exitCode === "number" ? out.exitCode : typeof out?.exit_code === "number" ? out.exit_code : null;
    return {
      type: "commandExecution",
      id: tc.toolCallId,
      command: acpCommandText(tc),
      status,
      aggregatedOutput: extractAcpOutput(tc.content, tc.rawOutput),
      exitCode,
      ...acpMeta,
    };
  }
  if (isAcpFileEdit(tc)) {
    return {
      type: "fileChange",
      id: tc.toolCallId,
      status,
      changes: acpFileChanges(tc),
      ...acpMeta,
    };
  }
  return {
    type: "toolCall",
    id: tc.toolCallId,
    name: tc.name ?? tc.kind ?? "tool",
    title: tc.title ?? tc.name ?? tc.kind ?? "tool",
    status,
    input: tc.rawInput,
    output: extractAcpOutput(tc.content, tc.rawOutput),
    ...acpMeta,
  };
}

/** A checklist as markdown lines: done, doing, still to do. */
export function stepsText(steps: Array<{ title?: unknown; status?: unknown }>): string {
  return steps
    .filter((st) => typeof st?.title === "string" && st.title.trim())
    .map((st) => {
      const status = String(st.status ?? "");
      const mark = /done|complete/i.test(status) ? "✓" : /progress|running|active/i.test(status) ? "▶" : /fail|cancel/i.test(status) ? "✕" : "○";
      return `- ${mark} ${String(st.title).trim()}`;
    })
    .join("\n");
}

/**
 * Stateful per-session translator from ACP `session/update` notifications to the same
 * Codex-shaped notifications `orchestrator/notifications.ts` already consumes.
 */
export class AcpEventMapper {
  private seq = 0;
  private message: { id: string; text: string } | null = null;
  private tools = new Map<string, AcpToolCall>();
  /** Sub-agents the orchestrator started, by role, in the order it started them. */
  private agents: string[] = [];
  private invoked = new Set<string>();
  /** A sub-agent's own tool calls carry `<its conversation id>:` before their id. */
  private agentIds = new Map<string, number>();

  constructor(private readonly sessionId: string) {}

  /**
   * The sub-agent a tool call belongs to, or null for the main agent. agy does not say which
   * conversation a started sub-agent got, so the first conversation seen is the first one
   * started, and so on (they are started one after another).
   */
  subagentOf(toolCallId: string): string | null {
    const conv = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i.exec(toolCallId)?.[1];
    if (!conv) return null;
    let n = this.agentIds.get(conv);
    if (n === undefined) this.agentIds.set(conv, (n = this.agentIds.size));
    return this.agents[n] ?? `Subagent ${n + 1}`;
  }

  /** Merges incremental fields from `tool_call` / `tool_call_update` and returns the combined state. */
  mergeToolCall(tc: AcpToolCall): AcpToolCall {
    const prev = this.tools.get(tc.toolCallId);
    const merged: AcpToolCall = {
      ...prev,
      ...tc,
      name: tc.name ?? prev?.name,
      kind: tc.kind ?? prev?.kind,
      title: tc.title ?? prev?.title,
      rawInput: tc.rawInput ?? prev?.rawInput,
      rawOutput: tc.rawOutput !== undefined ? tc.rawOutput : prev?.rawOutput,
      content: tc.content?.length ? tc.content : prev?.content,
      locations: tc.locations?.length ? tc.locations : prev?.locations,
      status: tc.status ?? prev?.status,
    };
    this.tools.set(tc.toolCallId, merged);
    return merged;
  }

  getToolCall(toolCallId: string): AcpToolCall | undefined {
    return this.tools.get(toolCallId);
  }

  /** Flushes any in-progress streamed agent message. */
  flush(turnId: string): IncomingNotification[] {
    const out: IncomingNotification[] = [];
    if (this.message) {
      out.push({
        method: "item/completed",
        params: { threadId: this.sessionId, turnId, item: { type: "agentMessage", id: this.message.id, text: this.message.text } },
      });
      this.message = null;
    }
    return out;
  }

  /** A new mapper picking up a turn another one started: keep its item ids apart from those. */
  rebase(): void {
    this.seq = Math.max(this.seq, Date.now());
  }

  resetTurn(): void {
    this.message = null;
    this.tools.clear();
  }

  handleUpdate(update: AcpSessionUpdate, turnId: string): IncomingNotification[] {
    const out: IncomingNotification[] = [];
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const content = update.content as AcpContentBlock | undefined;
        if (!content || content.type !== "text" || typeof content.text !== "string" || !content.text) break;
        if (!this.message) {
          const id = `agy_msg_${turnId}_${++this.seq}`;
          this.message = { id, text: "" };
          out.push({
            method: "item/started",
            params: { threadId: this.sessionId, turnId, item: { type: "agentMessage", id, text: "" } },
          });
        }
        this.message.text += content.text;
        out.push({
          method: "item/agentMessage/delta",
          params: { threadId: this.sessionId, turnId, itemId: this.message.id, delta: content.text },
        });
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        out.push(...this.flush(turnId));
        const merged = this.mergeToolCall(update as AcpToolCall);
        const done = merged.status === "completed" || merged.status === "failed";
        const input = merged.rawInput ?? (update as { args?: Record<string, unknown> }).args;
        if (merged.name === "invoke_subagent" && !this.invoked.has(merged.toolCallId)) {
          this.invoked.add(merged.toolCallId);
          const role = typeof input?.Role === "string" && input.Role.trim() ? input.Role.trim() : `Subagent ${this.agents.length + 1}`;
          this.agents.push(role);
        }
        // The orchestrator's checklist: one item per turn that changes in place.
        if (merged.name === "update_steps" && Array.isArray(input?.steps)) {
          out.push({ method: "item/started", params: { threadId: this.sessionId, turnId, item: { type: "plan", id: `agy_steps_${turnId}`, text: stepsText(input.steps) } } });
          if (done) this.tools.delete(merged.toolCallId);
          break;
        }
        if (merged.name === "exit_plan_mode" && typeof input?.plan === "string") {
          out.push({ method: done ? "item/completed" : "item/started", params: { threadId: this.sessionId, turnId, item: { type: "plan", id: merged.toolCallId, text: input.plan } } });
          if (done) this.tools.delete(merged.toolCallId);
          break;
        }
        const item = mapAcpToolCallToItem(merged);
        const agent = this.subagentOf(merged.toolCallId);
        if (agent) (item as { subagent?: string }).subagent = agent;
        out.push({
          method: done ? "item/completed" : "item/started",
          params: { threadId: this.sessionId, turnId, item },
        });
        if (done) this.tools.delete(merged.toolCallId);
        break;
      }
      case "plan": {
        // Standard ACP plan: entries with content and status.
        const entries = (update as { entries?: Array<{ content?: unknown; status?: unknown }> }).entries;
        if (Array.isArray(entries)) {
          out.push({ method: "item/started", params: { threadId: this.sessionId, turnId, item: { type: "plan", id: `agy_steps_${turnId}`, text: stepsText(entries.map((e) => ({ title: e.content, status: e.status }))) } } });
        }
        break;
      }
      case "usage_update": {
        const u = update as { used?: number; size?: number; usage?: { totalTokens?: number } };
        const used = typeof u.used === "number" ? u.used : typeof u.usage?.totalTokens === "number" ? u.usage.totalTokens : null;
        if (used !== null) {
          out.push({
            method: "thread/tokenUsage/updated",
            params: {
              threadId: this.sessionId,
              tokenUsage: {
                last: { totalTokens: used },
                modelContextWindow: typeof u.size === "number" ? u.size : null,
              },
            },
          });
        }
        break;
      }
      default:
        break;
    }
    return out;
  }
}
