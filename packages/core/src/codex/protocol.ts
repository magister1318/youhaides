/**
 * The subset of the `codex app-server` v2 protocol Youhaness uses, hand-copied from
 * `codex app-server generate-ts --experimental` (codex-cli 0.164.0; checked
 * again against 0.169.1 on 2026-11-18: everything Youhaness uses is unchanged, only optional fields were added).
 * Run `npm run gen:protocol` to regenerate the full bindings for reference
 * when bumping the pinned Codex version.
 */

export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type AskForApproval = "untrusted" | "on-request" | "never";
/** Who answers approval requests. `auto_review` has a Codex subagent decide, so Youhaness never sees them. */
export type ApprovalsReviewer = "user" | "auto_review" | "guardian_subagent";
export type TurnStatus = "completed" | "interrupted" | "failed" | "inProgress";

export interface DynamicToolSpec {
  type: "function";
  name: string;
  description: string;
  inputSchema: unknown;
}

export type UserInput =
  | { type: "text"; text: string; text_elements: unknown[] }
  | { type: "localImage"; path: string };

export interface ThreadStartParams {
  cwd?: string | null;
  model?: string | null;
  approvalPolicy?: AskForApproval | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  sandbox?: SandboxMode | null;
  developerInstructions?: string | null;
  serviceName?: string | null;
  ephemeral?: boolean | null;
  config?: Record<string, unknown> | null;
  dynamicTools?: DynamicToolSpec[] | null;
}

export interface ThreadResumeParams {
  threadId: string;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  sandbox?: SandboxMode | null;
  developerInstructions?: string | null;
  config?: Record<string, unknown> | null;
  excludeTurns?: boolean;
}

export interface Turn {
  id: string;
  status: TurnStatus;
  error: { message: string } | null;
}

export interface TurnStartParams {
  threadId: string;
  input: UserInput[];
  parentTurnId?: string | null;
  model?: string | null;
  effort?: string | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  outputSchema?: unknown;
}

export interface TurnSteerParams {
  threadId: string;
  input: UserInput[];
  expectedTurnId: string;
}

export type ThreadItem =
  | { type: "userMessage"; id: string }
  | { type: "agentMessage"; id: string; text: string }
  | { type: "reasoning"; id: string }
  | { type: "plan"; id: string; text?: string }
  | { type: "commandExecution"; id: string; command: string; status: string; aggregatedOutput?: string | null; exitCode?: number | null }
  | { type: "fileChange"; id: string; status: string; changes: Array<{ path: string; kind: unknown }> }
  | { type: "dynamicToolCall"; id: string; tool: string; status: string }
  | { type: "mcpToolCall"; id: string; server: string; tool: string; status: string }
  | { type: string; id: string; [k: string]: unknown };

export interface DynamicToolCallParams {
  threadId: string;
  turnId: string;
  callId: string;
  namespace: string | null;
  tool: string;
  arguments: any;
}

export interface DynamicToolCallResponse {
  contentItems: Array<{ type: "inputText"; text: string }>;
  success: boolean;
}

export interface CommandApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  reason?: string | null;
  command?: string | null;
  cwd?: string | null;
}

export interface FileChangeApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  reason?: string | null;
  grantRoot?: string | null;
}

export type ApprovalDecision = "accept" | "acceptForSession" | "decline" | "cancel";

export type LoginStartParams = { type: "chatgpt" } | { type: "chatgptDeviceCode" };
export type LoginStartResponse =
  | { type: "chatgpt"; loginId: string; authUrl: string }
  | { type: "chatgptDeviceCode"; loginId: string; verificationUrl: string; userCode: string };

export interface ModelListResponse {
  data: Array<{
    id: string;
    model: string;
    displayName: string;
    description: string;
    hidden: boolean;
    supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
    defaultReasoningEffort: string | null;
    isDefault: boolean;
  }>;
  nextCursor: string | null;
}

export interface AccountReadResponse {
  account: { type: string; email?: string | null; planType?: string | null } | null;
  requiresOpenaiAuth: boolean;
}

export function textInput(text: string, images: string[] = []): UserInput[] {
  return [{ type: "text", text, text_elements: [] }, ...images.map((path) => ({ type: "localImage" as const, path }))];
}

/** account/rateLimits/read and account/rateLimits/updated (subset). */
export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  /** Unix seconds. */
  resetsAt: number | null;
}
export interface RateLimitSnapshot {
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  planType?: string | null;
}

/** mcpServerStatus/list entry (the fields Youhaness reads). */
export interface McpServerStatus {
  name: string;
  tools: Record<string, { name: string; description?: string | null } | undefined>;
  toolsError: string | null;
  authStatus: "unknown" | "unsupported" | "notLoggedIn" | "bearerToken" | "oAuth";
  runtimeStatus?: string | null;
}
