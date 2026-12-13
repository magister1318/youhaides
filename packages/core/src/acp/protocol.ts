
/**
 * The subset of Agent Client Protocol (ACP) v1 Youhaness uses to drive `agy acp`
 * (measured against Antigravity CLI 1.5.27).
 */

export interface AcpInitializeParams {
  protocolVersion: number;
  clientCapabilities: {
    fs?: { readTextFile?: boolean; writeTextFile?: boolean };
    terminal?: boolean;
  };
  clientInfo: { name: string; version: string };
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
  sessionCapabilities?: {
    resume?: Record<string, unknown>;
    close?: Record<string, unknown>;
    load?: Record<string, unknown>;
    list?: Record<string, unknown>;
    additionalDirectories?: Record<string, unknown>;
    fork?: Record<string, unknown>;
  };
  mcpCapabilities?: { http?: boolean; sse?: boolean };
  _meta?: {
    antigravity?: {
      tier?: boolean;
      systemPrompt?: { append?: boolean };
      autoReview?: boolean;
    };
    [k: string]: unknown;
  };
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: { name?: string; version?: string };
  authMethods?: Array<{ id: string; name?: string; description?: string }>;
}

export interface AcpMcpServerConfig {
  name: string;
  command?: string;
  args?: string[];
  env?: Array<{ name: string; value: string }>;
  type?: string;
  url?: string;
  headers?: Array<{ name: string; value: string }>;
}

export interface AcpModelInfo {
  modelId: string;
  name: string;
  description?: string;
}

export interface AcpConfigOptionValue {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  category?: string;
  type: string;
  currentValue: string;
  options?: AcpConfigOptionValue[];
}

export interface AcpSessionMeta {
  antigravity?: {
    systemPrompt?: { append?: string };
    autoReview?: boolean;
  };
  [k: string]: unknown;
}

export interface AcpSessionNewParams {
  cwd: string;
  mcpServers: AcpMcpServerConfig[];
  _meta?: AcpSessionMeta;
}

export interface AcpSessionResumeParams {
  sessionId: string;
  cwd: string;
  mcpServers: AcpMcpServerConfig[];
  _meta?: AcpSessionMeta;
}

export interface AcpSessionNewResult {
  sessionId: string;
  models?: {
    availableModels?: AcpModelInfo[];
    currentModelId?: string;
  };
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name: string; description?: string }>;
  };
  configOptions?: AcpConfigOption[];
  _meta?: Record<string, unknown>;
}

export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: string; [k: string]: unknown };

export interface AcpPromptParams {
  sessionId: string;
  prompt: AcpContentBlock[];
  /** Expanded locally before sending the prompt. */
  _meta?: { youhaness?: { images?: string[]; turnId?: string }; [k: string]: unknown };
}

export interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface AcpPromptResult {
  stopReason: "end_turn" | "cancelled" | "max_tokens" | "max_turn_requests" | "refusal" | string;
  usage?: AcpUsage;
}

export type AcpToolCallContent =
  | { type: "diff"; path: string; newText: string; oldText?: string | null }
  | { type: "content"; content: AcpContentBlock }
  | { type: "terminal"; terminalId: string }
  | { type: string; [k: string]: unknown };

export interface AcpToolCall {
  toolCallId: string;
  name?: string;
  kind?: "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "other" | string;
  status?: "pending" | "in_progress" | "completed" | "failed" | string;
  title?: string;
  rawInput?: Record<string, unknown>;
  rawOutput?: unknown;
  content?: AcpToolCallContent[];
  locations?: Array<{ path: string; line?: number }>;
}

export type AcpSessionUpdate =
  | { sessionUpdate: "agent_message_chunk"; content?: AcpContentBlock }
  | { sessionUpdate: "agent_thought_chunk"; content?: AcpContentBlock }
  | ({ sessionUpdate: "tool_call" } & AcpToolCall)
  | ({ sessionUpdate: "tool_call_update" } & AcpToolCall)
  | { sessionUpdate: "usage_update"; used?: number; size?: number; usage?: AcpUsage; [k: string]: unknown }
  | { sessionUpdate: "session_info_update"; title?: string; [k: string]: unknown }
  | { sessionUpdate: string; [k: string]: unknown };

export interface AcpSessionUpdateNotification {
  sessionId: string;
  update: AcpSessionUpdate;
}

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
}

export interface AcpRequestPermissionParams {
  sessionId: string;
  toolCall: AcpToolCall;
  options: AcpPermissionOption[];
}

export interface AcpRequestPermissionResult {
  outcome:
    | { outcome: "selected"; optionId: string }
    | { outcome: "cancelled" };
}
