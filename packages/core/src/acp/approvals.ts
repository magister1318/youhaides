import type { ApprovalDecision } from "../codex/protocol.ts";
import { t } from "../i18n.ts";
import { approvalChanges, describeFileChange } from "../orchestrator/shared.ts";
import type { Approval, ApprovalChange } from "../types.ts";
import { acpCommandText, acpFileChanges, isAcpCommand, isAcpFileEdit, isAcpMcpCall } from "./events.ts";
import type { AcpRequestPermissionParams, AcpRequestPermissionResult, AcpToolCall } from "./protocol.ts";

export interface DescribedAcpPermission {
  kind: Approval["kind"];
  summary: string;
  reason: string | null;
  cwd?: string | null;
  changes?: ApprovalChange[];
}

/**
 * Maps an ACP `session/request_permission` request onto Youhaness's existing approval card fields
 * (`command` / `fileChange` / `mcpTool` / `permissions`).
 */
export function describeAcpPermission(
  params: AcpRequestPermissionParams,
  threadCwd?: string | null,
  cachedChanges?: ApprovalChange[],
  mergedToolCall?: AcpToolCall,
): DescribedAcpPermission {
  const tc: AcpToolCall = mergedToolCall ? { ...mergedToolCall, ...params.toolCall } : params.toolCall;
  if (isAcpMcpCall(tc)) {
    const input = tc.rawInput ?? {};
    const server = String(input.ServerName ?? input.server ?? "mcp");
    const tool = String(input.ToolName ?? input.tool ?? tc.name ?? "");
    const args = input.Arguments ?? input.arguments;
    const argsLine = args && typeof args === "object" && Object.keys(args as object).length ? JSON.stringify(args) : "";
    const summary = [`[${server}] ${tool}`.trim(), argsLine].filter(Boolean).join("\n");
    return {
      kind: "mcpTool",
      summary,
      reason: tc.title ?? null,
    };
  }
  if (isAcpCommand(tc)) {
    const command = acpCommandText(tc) || t("approvals.command");
    const rawCwd = tc.rawInput?.Cwd ?? tc.rawInput?.cwd;
    const cwd = typeof rawCwd === "string" && rawCwd ? rawCwd : (threadCwd ?? null);
    const reason = tc.title && tc.title !== command ? tc.title : null;
    return {
      kind: "command",
      summary: command,
      reason,
      cwd,
    };
  }
  if (isAcpFileEdit(tc)) {
    const extracted = approvalChanges(acpFileChanges(tc));
    const changes = extracted.length ? extracted : cachedChanges;
    const shown = describeFileChange(changes, null, tc.title ?? null);
    return {
      kind: "fileChange",
      ...shown,
    };
  }
  const inputSummary = tc.rawInput && Object.keys(tc.rawInput).length ? JSON.stringify(tc.rawInput).slice(0, 500) : null;
  return {
    kind: "permissions",
    summary: tc.title || tc.name || "Antigravity CLI",
    reason: inputSummary,
  };
}

/** Translates a Youhaness approval decision into ACP's `session/request_permission` response. */
export function acpApprovalAnswer(
  params: Pick<AcpRequestPermissionParams, "options">,
  decision: ApprovalDecision,
): AcpRequestPermissionResult {
  // A one-time decision must never grant persistent CLI permissions.
  const allow = decision === "accept" || decision === "acceptForSession";
  const option = params.options?.find(o => o.kind === (allow ? "allow_once" : "reject_once"));
  return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } };
}
