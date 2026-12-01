import type { CodexClient } from "../codex/client.ts";
import { type ApprovalDecision, type DynamicToolCallResponse, type ThreadItem } from "../codex/protocol.ts";
import type { IncomingRequest } from "../codex/rpc.ts";
import { base64ToBytes, type FileStore } from "../files.ts";
import { type Host } from "../host.ts";
import type { Memory } from "../memory.ts";
import { type Settings } from "../settings.ts";
import type { Store } from "../store.ts";
import type { AccountState, AllowRule, Approval, ApprovalChange, Attachment, FormField, Message, Project, Routine, RunnerInfo, ThreadState } from "../types.ts";

export interface OrchestratorOptions {
  store: Store;
  memory: (projectId: string) => Memory;
  /** Model for new Codex threads when nothing else picks one. */
  model?: string;
  /** Served by the hub: several PCs and a sign-in. */
  hub?: boolean;
  /** false: start no timers; the host calls tick() when nextDueAt() says (the hub's alarms). */
  timers?: boolean;
  approvalTransaction?: <T>(fn: () => T) => T;
  hubStatus?: () => import("../types.ts").HubStatus;
  /** Hub only: copies of uploads and of cloud threads' output, for when their PC is off. */
  files?: FileStore;
  /** Local core keeps thumbnails without duplicating the originals already on this PC. */
  thumbnailFiles?: FileStore;
  /** Where MCP servers and other small settings are kept; in memory when unset (tests). */
  settings?: Settings;
  /** Hub transport: approval answers must also work while the PC is disconnected. */
  respondToRunner?: (runnerId: string, id: IncomingRequest["id"], result: unknown) => void;
  /** How long a turn may show nothing at all before ADE restarts it (default 90 s). */
  stallMs?: number;
}

/** The local app's only PC, and where projects without a runnerId run. */
export const LOCAL_RUNNER = "local";

export interface PendingApproval extends Approval {
  runnerId: string;
  instance?: string;
  rpcId: IncomingRequest["id"];
  stateBefore: ThreadState;
  /** The request's params, which some answers echo back (permissions). */
  params: any;
}

/**
 * The answer Codex expects for each kind of approval request. MCP tool approvals come as
 * `mcpServer/elicitation/request`; answering them with an error makes Codex report
 * "user rejected MCP tool call".
 */
export function approvalAnswer(a: Pick<PendingApproval, "kind" | "params">, decision: ApprovalDecision, content?: Record<string, unknown>): unknown {
  const yes = decision === "accept" || decision === "acceptForSession";
  switch (a.kind) {
    case "mcpTool":
      if (!yes) return { action: decision === "cancel" ? "cancel" : "decline", content: null, _meta: null };
      return { action: "accept", content: a.params?.mode === "url" ? null : (content ?? {}), _meta: decision === "acceptForSession" ? { persist: "session" } : null };
    case "permissions":
      return { permissions: yes ? (a.params.permissions ?? {}) : {}, scope: decision === "acceptForSession" ? "session" : "turn" };
    default:
      return { decision };
  }
}

export function describePermissions(p: any): string {
  const parts: string[] = [];
  if (p?.network) parts.push("Network access");
  const fs = p?.fileSystem;
  if (fs) for (const [k, v] of Object.entries(fs)) if (Array.isArray(v) && v.length) parts.push(`${k}: ${v.join(", ")}`);
  return parts.join("\n") || "Extra permissions";
}

/** What the approval card shows for an MCP elicitation. */
/**
 * What "always allow in this project" covers for a request: one MCP tool, one program (with
 * its subcommand, like "git push"), or file changes. Null for requests too varied to allow
 * wholesale (permission requests).
 */
export function allowRuleOf(kind: Approval["kind"], params: any): AllowRule | null {
  if (kind === "fileChange") return { key: "fileChange", label: "파일 변경" };
  if (kind === "mcpTool") {
    const meta = params?._meta ?? {};
    const server = String(params?.serverName ?? "");
    // Codex names the tool only in its question: Allow the x MCP server to run tool "y"?
    const tool = String(meta.tool_name ?? meta.toolName ?? /tool "([^"]+)"/.exec(String(params?.message ?? ""))?.[1] ?? "");
    if (!server) return null;
    return { key: `mcp:${server}/${tool}`, label: tool ? `MCP ${server}: ${tool}` : `MCP ${server}` };
  }
  if (kind === "command") {
    const words = commandWords(String(params?.command ?? ""));
    if (!words.length) return null;
    const name = words.slice(0, 2).join(" ");
    return { key: `command:${name.toLowerCase()}`, label: `명령 ${name}` };
  }
  return null;
}

/** A command's program and subcommand, without the shell that wraps it ("git push" in `powershell -Command "git push origin x"`). */
function commandWords(command: string): string[] {
  let c = command.trim();
  const inner = /(?:^|\s)-(?:Command|c)\s+(["']?)([\s\S]*)\1\s*$/i.exec(c);
  if (/^("?[^"\s]*(?:powershell|pwsh|cmd|bash|sh)(?:\.exe)?"?)(\s|$)/i.test(c) && inner) c = inner[2]!.trim();
  const words = c.split(/\s+/).filter(Boolean).map((w) => w.replace(/^["']|["']$/g, ""));
  const program = (words[0] ?? "").split(/[\\/]/).pop()!.replace(/\.exe$/i, "");
  if (!program) return [];
  const sub = words[1];
  return sub && /^[a-z][\w-]*$/i.test(sub) ? [program, sub] : [program];
}

/** The fields of an MCP elicitation's requested schema (a flat object of primitives), in its order. */
export function formFields(schema: any): FormField[] {
  const props = schema?.properties;
  if (!props || typeof props !== "object") return [];
  const required = new Set<string>(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(props as Record<string, any>).map(([name, p]) => {
    const base = { name, label: String(p.title ?? name), ...(p.description ? { description: String(p.description) } : {}), required: required.has(name), ...(p.default !== undefined ? { default: p.default } : {}) };
    const opts = (list: any[] | undefined, names?: any[]) => (list ?? []).map((v: any, i: number) => (typeof v === "object" && v ? { value: String(v.const ?? v.value), label: String(v.title ?? v.const ?? v.value) } : { value: String(v), label: String(names?.[i] ?? v) }));
    if (p.type === "array") return { ...base, type: "choices" as const, options: opts(p.items?.enum ?? p.items?.anyOf ?? p.items?.oneOf), ...(p.minItems !== undefined ? { min: p.minItems } : {}), ...(p.maxItems !== undefined ? { max: p.maxItems } : {}) };
    if (p.enum || p.oneOf || p.anyOf) return { ...base, type: "choice" as const, options: opts(p.enum ?? p.oneOf ?? p.anyOf, p.enumNames) };
    if (p.type === "boolean") return { ...base, type: "boolean" as const };
    if (p.type === "number" || p.type === "integer") return { ...base, type: p.type as "number" | "integer", ...(p.minimum !== undefined ? { min: p.minimum } : {}), ...(p.maximum !== undefined ? { max: p.maximum } : {}) };
    return { ...base, type: "string" as const, ...(p.format ? { format: String(p.format) } : {}), ...(p.minLength !== undefined ? { min: p.minLength } : {}), ...(p.maxLength !== undefined ? { max: p.maxLength } : {}) };
  });
}

/** What the person filled in, typed as the schema asks; empty optional fields left out. */
export function formContent(form: FormField[], given: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of form) {
    const v = given[f.name];
    if (v === undefined || v === "" || (Array.isArray(v) && !v.length && !f.required)) continue;
    if (f.type === "number" || f.type === "integer") {
      const n = Number(v);
      if (Number.isFinite(n)) out[f.name] = f.type === "integer" ? Math.trunc(n) : n;
    } else if (f.type === "boolean") out[f.name] = v === true || v === "true";
    else if (f.type === "choices") out[f.name] = Array.isArray(v) ? v.map(String) : [String(v)];
    else out[f.name] = String(v);
  }
  return out;
}

export function describeElicitation(params: any): { summary: string; reason: string | null } {
  const meta = params._meta ?? {};
  const shown = Array.isArray(meta.tool_params_display)
    ? meta.tool_params_display.map((p: any) => `${p.display_name ?? p.name}: ${typeof p.value === "string" ? p.value : JSON.stringify(p.value)}`)
    : [];
  const head = params.mode === "url" ? `${params.message}\n${params.url}` : String(params.message ?? "");
  return {
    summary: [`[${params.serverName}] ${head}`, ...shown].join("\n"),
    reason: typeof meta.tool_description === "string" ? meta.tool_description : null,
  };
}

/** A PC: its Codex and its folders while it is connected. */
export interface Runner {
  info: RunnerInfo;
  codex: CodexClient | null;
  host: Host | null;
  /** Codex threads resumed in the PC's current app-server. */
  loaded: Set<string>;
  /** Detects a disconnect even if the PC reconnected before an old request rejected. */
  connection: number;
  instance?: string;
  /** Settles once the threads its Codex still has are known again (after a hub restart). */
  ready?: Promise<void>;
  /** Uploads known to be on this PC, by file name: where they are. */
  uploadPaths?: Map<string, string>;
  unsubscribe?: () => void;
}

/** The PC is not connected; the message names it. */
export class OfflineError extends Error {}

/** An upload id the core does not know (finished, given up, or lost in a restart): start the file over. */
export class UploadGoneError extends Error {}

/** Reasoning effort for coordinators unless the person or the project picks one. */
export const COORDINATOR_EFFORT = "low";

/** Items that may run for minutes without a word (a build, a slow tool), so a quiet turn running one is not stalled. */
export const LONG_ITEMS = new Set(["commandExecution", "mcpToolCall", "dynamicToolCall"]);

/** How long a turn may show nothing at all before ADE restarts it. */
export const STALL_MS = 90_000;

/** Preparation lost in a restart must not leave a thread working forever. */
export const WORKING_RECOVERY_MS = 3 * 60_000;

/** System notes that report trouble, kept for diagnostics. */
export const PROBLEM = /못했|실패|오류|멈췄|끊겼|응답이 없/;

/** How often wakeups and routines are checked, and how often a watched PR is read. */
export const SCHEDULE_MS = 30_000;

export const PR_POLL_MS = 3 * 60_000;

/** A routine as the page or a tool sent it, checked: at least every 15 minutes, with a title and a task. */
export function cleanRoutine(r: Partial<Routine>): Routine {
  const title = String(r.title ?? "").trim().slice(0, 80);
  const task = String(r.task ?? "").trim().slice(0, 4000);
  const everyMinutes = Math.round(Number(r.everyMinutes));
  const nextAt = Number(r.nextAt);
  if (!title || !task) throw new Error("반복 작업에는 이름과 할 일이 있어야 합니다.");
  if (!Number.isFinite(everyMinutes) || everyMinutes < 15) throw new Error("반복 간격은 15분 이상이어야 합니다.");
  if (!Number.isFinite(nextAt)) throw new Error("반복 작업의 첫 시간이 올바르지 않습니다.");
  return {
    id: typeof r.id === "string" && r.id ? r.id : id("rtn"),
    title,
    task,
    code: !!r.code,
    everyMinutes,
    nextAt,
    ...(r.paused ? { paused: true } : {}),
    ...(r.lastRunAt ? { lastRunAt: r.lastRunAt } : {}),
    ...(r.lastThreadId ? { lastThreadId: r.lastThreadId } : {}),
  };
}

/** A GitHub pull request address without anything after its number, or null. */
export function prUrlOf(text: string): string | null {
  return text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/)?.[0] ?? null;
}

/** Messages per thread in the first snapshot and per "load older" page. */
export const HISTORY_PAGE = 150;

/** Messages of each project chat in the first snapshot. */
export const CHAT_PAGE = 60;

export const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

export const NO_ACCOUNT: AccountState = { loggedIn: false, email: null, plan: null, pendingLogin: null };

/** The most of a tool's output, diff or result one activity row keeps for the person to expand. */
const DETAIL_LIMIT = 4000;

/** The end of `text` (where errors and results are) within DETAIL_LIMIT; empty when there is nothing. */
function detailOf(text: string | null | undefined, keepEnd = true): string | undefined {
  const t = (text ?? "").trim();
  if (!t) return undefined;
  if (t.length <= DETAIL_LIMIT) return t;
  return keepEnd ? `…\n${t.slice(-DETAIL_LIMIT)}` : `${t.slice(0, DETAIL_LIMIT)}\n…`;
}

function mcpResultText(it: any): string {
  if (it.error) return `오류: ${it.error.message ?? JSON.stringify(it.error)}`;
  const content = it.result?.content;
  if (Array.isArray(content)) return content.map((c: any) => (c?.type === "text" ? c.text : `[${c?.type ?? "내용"}]`)).join("\n");
  return it.result ? JSON.stringify(it.result, null, 2) : "";
}

export function describeActivity(item: ThreadItem): Message["activity"] | null {
  const it = item as any;
  const withDetail = (a: NonNullable<Message["activity"]>, detail: string | undefined) => (detail ? { ...a, detail } : a);
  switch (item.type) {
    case "commandExecution": {
      const out = detailOf(it.aggregatedOutput);
      const exit = typeof it.exitCode === "number" ? `종료 코드 ${it.exitCode}` : "";
      return withDetail({ kind: "command", summary: it.command ?? "", status: it.status ?? "" }, [exit, out].filter(Boolean).join("\n") || undefined);
    }
    case "fileChange":
      return withDetail(
        { kind: "fileChange", summary: (it.changes ?? []).map((c: any) => c.path).join(", "), status: it.status ?? "" },
        detailOf((it.changes ?? []).map((c: any) => (c.diff ? `--- ${c.path}\n${c.diff}` : "")).filter(Boolean).join("\n"), false),
      );
    case "mcpToolCall": {
      const args = it.arguments && Object.keys(it.arguments).length ? `입력: ${JSON.stringify(it.arguments)}` : "";
      return withDetail({ kind: "tool", summary: `${it.server}.${it.tool}`, status: it.status ?? "" }, detailOf([args, mcpResultText(it)].filter(Boolean).join("\n\n")));
    }
    case "webSearch":
      // The query often arrives only on completion, or only inside the action.
      return {
        kind: "webSearch",
        summary: it.query || it.action?.query || it.action?.queries?.[0] || it.action?.url || "웹 검색",
        status: "",
      };
    case "reasoning": {
      // Only the summary Codex chose to show; raw reasoning stays out.
      const summary = (Array.isArray(it.summary) ? it.summary : []).join("\n\n").trim();
      if (!summary) return null;
      const title = /^\*\*(.+?)\*\*/.exec(summary)?.[1] ?? summary.split("\n")[0]!.slice(0, 80);
      return withDetail({ kind: "reasoning", summary: title, status: "" }, detailOf(summary, false));
    }
    case "plan":
      return it.text ? withDetail({ kind: "plan", summary: "계획", status: "" }, detailOf(it.text, false)) : null;
    default:
      return null;
  }
}

/** A project without a folder: its threads run on whichever PC is on. */
export const isCloud = (project: Project | undefined) => !!project && !project.repoPath;

export const ok = (text: string): DynamicToolCallResponse => ({ contentItems: [{ type: "inputText", text }], success: true });

export const fail = (text: string): DynamicToolCallResponse => ({ contentItems: [{ type: "inputText", text }], success: false });

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Per file, and over all files of one approval, the most diff a card shows. */
const DIFF_LIMIT = 20_000;

const DIFFS_LIMIT = 100_000;

export function approvalChanges(changes: unknown[]): ApprovalChange[] {
  let left = DIFFS_LIMIT;
  return changes.map((raw) => {
    const c = raw as { path?: string; kind?: { type?: string }; diff?: string };
    const kind = c.kind?.type === "add" || c.kind?.type === "delete" ? c.kind.type : "update";
    const full = c.diff ?? "";
    const room = Math.max(0, Math.min(DIFF_LIMIT, left));
    left -= Math.min(full.length, room);
    return { path: c.path ?? "", kind, diff: full.slice(0, room), ...(full.length > room ? { cut: true } : {}) };
  });
}

export function describeFileChange(changes: ApprovalChange[] | undefined, grantRoot: string | null | undefined, reason: string | null | undefined) {
  const list = changes ?? [];
  const head = list.length ? `파일 ${list.length}개: ${list.map((c) => c.path.split(/[\\/]/).pop()).join(", ")}` : "파일 수정";
  return { summary: `${head}${grantRoot ? `\n(${grantRoot} 아래에 쓰기 허용 요청)` : ""}`, reason: reason ?? null, ...(list.length ? { changes: list } : {}) };
}

/** A Codex error in Korean, with what to do next. */
export function codexTrouble(message: string): string {
  const m = message.toLowerCase();
  if (/usage limit|rate limit|quota|429/.test(m)) return `ChatGPT 사용 한도에 걸렸습니다. 한도가 풀리면(왼쪽 아래 사용량 막대) 메시지를 다시 보내 주세요. (${message})`;
  if (/unauthori[sz]ed|401|not logged in|login|token.*(expired|invalid)/.test(m)) return `ChatGPT 로그인이 풀렸습니다. PC 창에서 다시 로그인한 뒤 메시지를 다시 보내 주세요. (${message})`;
  if (/context window|context length|too long|maximum context/.test(m)) return `대화가 너무 길어져 더 진행할 수 없습니다. 새 스레드로 나눠 맡겨 주세요. (${message})`;
  if (/stream|disconnect|network|timed? ?out|econn|socket|503|502|overloaded/.test(m)) return `Codex 서버와의 연결이 끊겼습니다. 잠시 뒤 메시지를 다시 보내 주세요. (${message})`;
  return `${message}. 같은 메시지를 다시 보내 보고, 계속되면 알려 주세요.`;
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const fromBase64 = base64ToBytes;

/** Deleted shared files are remembered this long, and this many, so PCs that were off drop them too. */
export const SHARED_TOMBSTONE_MS = 30 * 86400_000;

export const SHARED_TOMBSTONES = 200;

/** Whether shared-folder `path` is `target` or inside it ("" is the whole folder). */
export function sharedMatch(path: string, target: string): boolean {
  return !target || path === target || path.startsWith(`${target}/`);
}

/** Attached files, named with their paths so agents (and threads they start) can open them. */
export function withAttachments(text: string, attachments: Attachment[]): string {
  if (!attachments.length) return text;
  const list = attachments.map((a) => `- ${a.name} (${a.mime || "file"}, ${a.size} bytes): ${a.path}`).join("\n");
  return `${text}\n\n<attachments>\n${list}\n</attachments>`;
}

export const imagesOf = (attachments: Attachment[]) => attachments.filter((a) => a.mime.startsWith("image/")).slice(0, 8).map((a) => a.path);

/** A short fingerprint of a text, to notice when it changed. */
export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${(h >>> 0).toString(36)}`;
}
