/** The Codex CLI version Youhaness's app-server protocol use was tested against. */
export const TESTED_CODEX_VERSION = "0.169.1";

export type ThreadKind = "coordinator" | "worker";

/** What the user sees in the thread list. */
/** `review`: the work is finished and waits for the person to look at it (code to merge, a draft to approve). */
export type ThreadState = "idle" | "working" | "blocked" | "review" | "done" | "failed";

export type Engine = "codex" | "agy" | "claude";

export interface Project {
  engine?: Engine;
  filePins?: string[];
  id: string;
  name: string;
  /**
   * A folder on one PC (`runnerId`) that the project works in, usually a git repo.
   * Unset for a cloud project: its threads run on whichever PC is on.
   */
  repoPath?: string;
  /** An imported folder path that needs reconnecting on this PC. */
  folderNeedsReconnect?: string;
  /** Cloud projects with code: the git remote each PC clones, e.g. a GitHub URL. */
  repoUrl?: string;
  /** Standing instructions for every agent in the project. */
  instructions: string;
  coordinatorThreadId: string;
  /** Folder projects: the id of the local runner. */
  runnerId?: string;
  /** Explicit mappings of this PC-folder project on other PCs. */
  folderMappings?: Record<string, string>;
  /** Requests every thread of the project may do without asking ("always allow in this project"). */
  allow?: AllowRule[];
  /** Kept at the top of the project list. */
  pinned?: boolean;
  /** Place in the project list once the person has dragged projects into an order. */
  order?: number;
  /** MCP servers (added in Youhaness) this project's threads go without. */
  mcpOff?: string[];
  /** Default model and effort for the coordinator and for new threads; unset = Codex config. */
  defaults?: { coordinator?: ModelChoice; thread?: ModelChoice };
  /** Work that starts a new thread on a schedule. */
  routines?: Routine[];
  createdAt: number;
}

/** A recurring task: every `everyMinutes`, from `nextAt`, a new thread starts with `task`. */
export interface Routine {
  id: string;
  title: string;
  task: string;
  /** code: the thread gets a worktree (or the repository), like spawn_thread's kind "code". */
  code: boolean;
  everyMinutes: number;
  nextAt: number;
  paused?: boolean;
  lastRunAt?: number;
  lastThreadId?: string;
}

/** One kind of request a project allows without asking: an MCP tool, a command, or file changes. */
export interface AllowRule {
  /** e.g. "mcp:github/create_issue", "command:git push", "fileChange". */
  key: string;
  /** What the person sees, e.g. "MCP github: create_issue". */
  label: string;
}

export interface ModelChoice {
  model: string | null;
  effort: string | null;
}

/** Durable input, including its one recovery attempt and an RPC whose answer may be lost. */
export interface PendingInput {
  id?: string;
  /** Editable user text and its message; protocol text still carries attachments. */
  userText?: string;
  messageId?: string;
  attachmentCount?: number;
  waitForTurn?: boolean;
  text: string;
  images: string[];
  recovered?: boolean;
  delivery?: { kind: "start" | "steer"; afterTurnId: string | null; userMessageIds: string[] };
}

export interface Thread {
  routineRun?: boolean;
  id: string;
  /** How full the model's context is (tokens of the last request) and how often Codex compacted it. */
  context?: { used: number; window: number | null; compactions?: number; compactedAt?: number };
  projectId: string;
  kind: ThreadKind;
  title: string;
  state: ThreadState;
  /** Codex thread id inside app-server. */
  codexThreadId: string | null;
  /** Turn currently running in Codex, if any. New input to this thread steers it. */
  activeTurnId: string | null;
  /** Inputs not yet accepted by Codex, including deliveries waiting for an offline PC. */
  pendingInputs?: PendingInput[];
  /** Input of the current turn, for recovering a working thread whose turn was lost. */
  pendingInput?: PendingInput;
  /** Where Codex works; empty until the thread's PC prepared it. */
  cwd: string;
  /** The PC running this thread. Unset: the project's PC. */
  runnerId?: string;
  /** An explicit move stays bound even before its first turn, including while offline. */
  runnerPinned?: boolean;
  pendingMove?: { runnerId: string; requestedAt: number };
  handover?: string;
  /** Workers not started yet: whether they get a git checkout (code) or a plain folder. */
  code?: boolean;
  /** Code threads: their own checkout, the commit it started from and the branch to merge back into. */
  worktree: { path: string; branch: string; base?: string; baseBranch?: string } | null;
  completion?: { at: number; seen?: boolean };
  checklistUpdatedAt?: number;
  pendingFiles?: { since:number; paths:string[] };
  checklist: string;
  checklistSource?: "plan";
  /** Model and reasoning effort for this thread's next turns; null = Codex default. */
  model?: string | null;
  effort?: string | null;
  /** Hidden from the thread list until shown again. */
  archived?: boolean;
  pinnedAt?: number;
  stateSince?: number;
  /** A fork: the thread it was split from. Its conversation so far was copied in. */
  forkOf?: string;
  /** The thread wakes itself at `at` with `note` (wake_me_later). */
  wake?: { at: number; note: string };
  /** A pull request whose CI and reviews wake the thread. `seen`: events already delivered. */
  pr?: { url: string; state: "open" | "merged" | "closed"; seen: string[]; checkedAt?: number; failing?: string[] };
  /** The person chose "always allow": Youhaness answers this thread's approval requests itself. */
  alwaysAllow?: boolean;
  /** The app restarted while this thread was working; the turn was lost. */
  interrupted?: boolean;
  /** The project instructions this thread's Codex context has (a fingerprint, see withNewInstructions). */
  instructionsSeen?: string;
  /** Coordinator only: the prompt version its Codex thread was started with. */
  promptVersion?: number;
  createdAt: number;
  updatedAt: number;
}

/** Who wrote a message. `thread` messages carry `fromThreadId`. */
export type Author = "user" | "agent" | "coordinator" | "thread" | "system";

/** System notices that can repeat many times in a row. */
export type NoticeKind = "blocked";

export interface Message {
  /** The queued instruction was cancelled before delivery. */
  cancelled?: boolean;
  id: string;
  threadId: string;
  author: Author;
  fromThreadId?: string;
  text: string;
  /** Still streaming deltas from Codex. */
  partial?: boolean;
  /**
   * System notices only: what kind of notice this is, for notices that can repeat
   * (the page shows repeats of the same kind and text as one line with a count).
   */
  notice?: NoticeKind;
  /** Tool/command activity rendered compactly in the UI. */
  activity?: { kind: string; summary: string; status: string; detail?: string };
  /** Files the person attached. */
  attachments?: Attachment[];
  /** Files a thread produced that this message hands over, shown as cards that open them. */
  outputs?: OutputFile[];
  /** A thread card: this message announces the thread with this id. */
  threadRef?: string;
  /** The person's messages: the id the page gave it, so the page knows it arrived. */
  clientId?: string;
  ts: number;
}

export interface Attachment {
  name: string;
  mime: string;
  size: number;
  /** Where the file is on this PC. */
  path: string;
  /** Served by the core for previews. */
  url: string;
  /** Browser-made thumbnail; the viewer still opens `url`. */
  thumb?: string;
}

/** A file in a thread's folder, served at /thread-files/<threadId>/<path>. */
export interface OutputFile {
  threadId: string;
  /** Relative to the thread's folder, with forward slashes. */
  path: string;
}

/** A message that matched a search. */
export interface SearchHit {
  threadId: string;
  messageId: string;
  author: Author;
  /** The matching text with a little around it. */
  snippet: string;
  ts: number;
}

/** One file in a project's library. */
export interface LibraryItem {
  /** output: a thread handed it over; attachment: the person attached it; shared: in the project's shared folder. */
  kind: "output" | "attachment" | "shared";
  name: string;
  /** Folder it is in, relative to where it lives. */
  where?: string;
  threadId?: string;
  /** Outputs: path in the thread's folder. */
  path?: string;
  url: string;
  size?: number;
  /** When it was handed over, attached or last changed. */
  ts: number;
}

/** A file as the page sends it. */
export interface UploadThumbnail {
  mime: "image/webp" | "image/jpeg";
  data: string;
}

export interface Upload {
  name: string;
  mime: string;
  /** Base64 contents; empty when the file came ahead in pieces (`uploadId`). */
  data: string;
  /** A large file already sent in pieces (Orchestrator.beginUpload). */
  uploadId?: string;
  thumb?: UploadThumbnail;
}

/** What a thread changed or produced, for review in the app. */
export interface ThreadReview {
  threadId: string;
  /** Code threads: changes against the commit the thread started from. */
  diff: {
    branch: string;
    baseBranch: string | null;
    files: Array<{ path: string; added: number; removed: number; status: string }>;
    /** Unified diff, cut at a size limit. */
    patch: string;
    truncated: boolean;
    commits: string[];
    uncommitted: boolean;
    /** Older runners cannot report whether commits are only local. */
    unpushed?: boolean;
  } | null;
  /** Files in the thread's folder (research threads) or changed files (code threads). */
  files: Array<{ path: string; size: number; mtime: number; url: string }>;
  /** Links the thread's messages mention. */
  links: string[];
  stored?: boolean;
}

export interface Approval {
  id: string;
  threadId: string;
  kind: "command" | "fileChange" | "mcpTool" | "permissions";
  summary: string;
  reason: string | null;
  /** Commands: the folder they run in. */
  cwd?: string | null;
  /** File changes: what each file would become (unified diff; a new file's whole text). */
  changes?: ApprovalChange[];
  /** What "always allow in this project" would allow from now on. */
  allow?: AllowRule;
  /** An MCP server asks for values: the card shows these fields to fill in. */
  form?: FormField[];
  /** An MCP server asks the person to finish something on a web page first. */
  url?: string;
  createdAt: number;
}

/** One value an MCP server asks for (MCP elicitation, flattened). */
export interface FormField {
  name: string;
  label: string;
  description?: string;
  type: "string" | "number" | "integer" | "boolean" | "choice" | "choices";
  required: boolean;
  /** choice / choices: the values and how to show them. */
  options?: Array<{ value: string; label: string }>;
  /** string: email, uri, date, date-time. */
  format?: string;
  default?: unknown;
  min?: number;
  max?: number;
}

export interface ApprovalChange {
  path: string;
  kind: "add" | "delete" | "update";
  diff: string;
  /** The diff was cut short to keep the card small. */
  cut?: boolean;
}

export interface Decision {
  id: string;
  threadId: string;
  question: string;
  options: string[];
  /** What happens with each option, by index. */
  consequences?: Array<string | null>;
  /** Background the person needs to choose. */
  context?: string | null;
  /** Why the recommended option. */
  reason?: string | null;
  recommended: number | null;
  chosen: number | null;
  /** The person answered in their own words instead of picking. */
  answer?: string | null;
  /** The thread took the question back; it needs no answer. */
  withdrawn?: boolean;
  createdAt: number;
}

export interface ModelOption {
  id: string;
  displayName: string;
  description: string;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
}

export interface UsageWindow {
  usedPercent: number;
  windowMins: number | null;
  /** Epoch ms. */
  resetsAt: number | null;
}

export interface AccountState {
  loggedIn: boolean;
  email: string | null;
  plan: string | null;
  /** Plan usage: primary is the short window (e.g. 5 hours), secondary the long one (e.g. weekly). */
  usage?: { primary: UsageWindow | null; secondary: UsageWindow | null } | null;
  pendingLogin: { loginId: string; authUrl?: string; verificationUrl?: string; userCode?: string } | null;
  /** False until Codex has said whether anyone is signed in, so the app does not offer a sign-in it may not need. */
  checked?: boolean;
}

/** A PC with Codex that projects run on. The local app has exactly one, "local". */
export interface RunnerInfo {
  claudeUsage?: AccountState["usage"];
  id: string;
  name: string;
  online: boolean;
  /** Last time the PC connected or disconnected. */
  seenAt: number;
  account: AccountState;
  models: ModelOption[];
  /** What Codex uses when Youhaness does not pick: its config.toml model and effort, and its version. */
  codexDefaults: ModelChoice & { version: string | null };
  /** The Youhaness desktop app running this PC's runner; null for a runner started by hand. */
  appVersion?: string | null;
}

export interface ThreadMoveInfo {
  threadId: string;
  from: string;
  targets: Array<{ runnerId: string; name: string; reason?: string }>;
  uncommitted: boolean | null;
  unpushed: boolean | null;
}

/** What a PC reports about itself for the diagnostics screen. */
export interface PcDiagnostics {
  os: string;
  node: string;
  nodeSource?: "bundled" | "system";
  nodePath?: string;
  dataDir: string;
  diskFreeMb: number | null;
  git: string | null;
  gh: string | null;
  /** `gh auth status`, when gh is there. */
  ghAuth: string | null;
  /** The last lines of the desktop app's log (runner output), newest last. */
  log: string;
  logFile: string | null;
}

export interface Diagnostics {
  at: number;
  runner: RunnerInfo;
  pc: PcDiagnostics | null;
  /** Why `pc` is missing: the PC is off, or too old to answer. */
  pcError?: string;
  /** Recent failures Youhaness noted in threads that run on this PC (newest first). */
  problems: Array<{ ts: number; threadId: string; title: string; text: string }>;
  threads: { total: number; working: number };
}

/** Everything the UI needs; sent on connect, then kept fresh with events. */
export interface SavedPrompt {
  id: string;
  title: string;
  body: string;
  projectId?: string;
  order?: number;
}

export type CodexStatus = { state: "starting" | "installing" | "ready" | "failed"; version?: string; latest?: string };

export interface Snapshot {
  codexStatus?: CodexStatus;
  preferences?: import("./preferences.ts").AppPreferences;
  savedPrompts?: SavedPrompt[];
  runners: RunnerInfo[];
  projects: Project[];
  threads: Thread[];
  messages: Message[];
  approvals: Approval[];
  decisions: Decision[];
  /** Threads whose snapshot holds only the latest messages; older ones load on request. */
  olderMessages?: string[];
}

export interface DesktopNotice {
  kind: import("./preferences.ts").NotificationKind | "test";
  title: string;
  body: string;
  thread: string;
}

export type UiEvent =
  | { type: "desktopNotice"; notice: DesktopNotice }
  | { type: "codexStatus"; status: CodexStatus }
  | { type: "projectCreated"; requestId: string; project: Project }
  | { type: "preferences"; preferences: import("./preferences.ts").AppPreferences }
  | { type: "moveInfo"; info: ThreadMoveInfo }
  | { type: "savedPrompts"; prompts: SavedPrompt[] }
  | { type: "fileHistory"; threadId: string; messages: Message[]; hasMore: boolean; beforeId?: string }
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "runner"; runner: RunnerInfo }
  | { type: "runnerRemoved"; id: string }
  | { type: "project"; project: Project }
  | { type: "projectRemoved"; id: string }
  | { type: "threadRemoved"; id: string }
  | { type: "thread"; thread: Thread }
  | { type: "message"; message: Message }
  | { type: "approval"; approval: Approval }
  | { type: "approvalResolved"; id: string }
  | { type: "decision"; decision: Decision }
  | { type: "history"; threadId: string; messages: Message[]; hasMore: boolean }
  | { type: "review"; review: ThreadReview }
  | { type: "library"; projectId: string; items: LibraryItem[] }
  | { type: "diagnostics"; runnerId: string; report: Diagnostics }
  | { type: "searchResults"; q: string; hits: SearchHit[] }
  | { type: "memory"; projectId: string; files: Array<{ name: string; content: string }> }
  | { type: "notice"; message: string }
  | { type: "folders"; runnerId: string; listing: FolderListing }
  | { type: "folderPicked"; runnerId: string; path: string | null }
  /** MCP servers and how each connected PC sees them (or why it could not say). */
  | { type: "mcp"; servers: McpServerView[]; status: Record<string, McpStatus[] | { error: string }> }
  | { type: "mcpLogin"; runnerId: string; name: string; url: string }
  /** A message the page sent could not be taken; the page keeps it to send again. */
  | { type: "sendFailed"; clientId: string; message: string }
  | { type: "error"; message: string };

export type UiCommand =
  | { type: "noticeFocus"; threadId: string | null }
  | { type: "testNotification" }
  | { type: "checkCodex" }
  | { type: "setLanguage"; language: import("./preferences.ts").LanguagePreference; system: import("./preferences.ts").Locale }
  | { type: "systemLanguage"; system: import("./preferences.ts").Locale }
  | { type: "finishOnboarding" }
  | { type: "setNotifications"; kind: import("./preferences.ts").NotificationKind; enabled: boolean }
  | { type: "refreshAccount"; runnerId: string }
  | { type: "loadMoveInfo"; threadId: string }
  | { type: "moveThread"; threadId: string; runnerId: string; afterTurn?: boolean; acceptLocalChanges?: boolean }
  | { type: "cancelThreadMove"; threadId: string }
  | { type: "mapProjectFolder"; projectId: string; runnerId: string; path: string }
  | { type: "loadFileHistory"; threadId: string; beforeId?: string; limit?: number }
  | { type: "updatePendingInput"; threadId: string; inputId: string; action: "edit" | "delete" | "up" | "down"; text?: string }
  | { type: "pinThread"; threadId: string; pinned: boolean }
  | { type: "savePrompt"; id?: string; title: string; body: string; projectId?: string }
  | { type: "deletePrompt"; id: string }
  | { type: "reorderPrompts"; ids: string[] }
  | { type: "login"; runnerId: string; method?: "chatgpt" | "chatgptDeviceCode" }
  | { type: "createProject"; engine?: Engine; name: string; repoPath?: string; repoUrl?: string; instructions?: string; runnerId?: string; requestId?: string }
  | { type: "listFolders"; runnerId: string; path: string | null }
  | { type: "pickFolder"; runnerId: string }
  | { type: "updateApp"; runnerId: string }
  /** Looks for a newer Codex CLI on that PC and reads its models again. */
  | { type: "refreshCodex"; runnerId: string }
  | { type: "loadMcp" }
  /** `keepSecrets`: an edit that leaves the token and env as they were. */
  | { type: "saveMcp"; server: McpServer; previousName?: string; keepSecrets?: boolean }
  | { type: "removeMcp"; name: string }
  | { type: "mcpLogin"; runnerId: string; name: string }
  /** A sign-in finished on another device: the localhost address its page ended at, for the PC to open. */
  | { type: "finishLogin"; runnerId: string; url: string }
  | { type: "deleteProject"; projectId: string }
  /** `clientId` deduplicates delivery. `steer` sends immediately to an active turn. */
  | { type: "send"; threadId: string; text: string; uploads?: Upload[]; clientId?: string; steer?: boolean }
  | { type: "spawnThread"; projectId: string; text: string; uploads?: Upload[]; clientId?: string }
  | { type: "setThreadModel"; threadId: string; model: string | null; effort: string | null }
  | { type: "interrupt"; threadId: string }
  /** `note`: with a decline, why; it goes to the thread as the person's message. */
  /** `acceptForProject`: allow this and every later request like it in the project (Approval.allow). */
  | { type: "resolveApproval"; id: string; decision: "accept" | "acceptForSession" | "acceptForProject" | "decline" | "cancel"; note?: string; content?: Record<string, unknown> }
  | { type: "chooseDecision"; id: string; choice: number }
  /** The person answers a decision card in words. */
  | { type: "answerDecision"; id: string; text: string }
  | { type: "seeCompletions"; items:{ threadId:string; at:number }[]; seen:boolean }
  | { type: "setThreadState"; threadId: string; state: ThreadState }
  /** Without beforeId: the newest page, for a thread whose messages the page doesn't have yet. */
  | { type: "loadHistory"; threadId: string; beforeId?: string; before?: string; limit?: number }
  | { type: "renameThread"; threadId: string; title: string }
  | { type: "archiveThread"; threadId: string; archived: boolean }
  /** Removes a thread and its conversation for good (not the coordinator). */
  | { type: "deleteThread"; threadId: string }
  /** A new thread that carries on from this one's conversation, to try another way. */
  | { type: "forkThread"; threadId: string; messageId?: string; before?: boolean }
  | { type: "cancelWake"; threadId: string }
  | { type: "diagnose"; runnerId: string }
  | { type: "reorderProjects"; ids: string[] }
  | { type: "moveProject"; projectId: string; repoPath?: string; repoUrl?: string }
  | { type: "watchPr"; threadId: string; url: string | null }
  | { type: "runRoutine"; projectId: string; routineId: string }
  | { type: "setAlwaysAllow"; threadId: string; on: boolean }
  | { type: "resumeThread"; threadId: string }
  | { type: "loadReview"; threadId: string }
  | { type: "loadLibrary"; projectId: string }
  | { type: "deleteShared"; projectId: string; path: string | null }
  | { type: "search"; q: string }
  | { type: "mergeThread"; threadId: string }
  | { type: "createPullRequest"; threadId: string }
  | { type: "loadMemory"; projectId: string }
  | { type: "writeMemory"; projectId: string; name: string; content: string }
  | { type: "deleteMemory"; projectId: string; name: string }
  | { type: "updateProject"; projectId: string; filePin?: { key: string; pinned: boolean }; name?: string; instructions?: string; defaults?: Project["defaults"]; allow?: AllowRule[]; mcpOff?: string[]; pinned?: boolean; routines?: Routine[] };

/**
 * An MCP server Youhaness adds to every PC's Codex (`mcp_servers.<name>` in config.toml), so every
 * thread on any PC can use it. Either a streamable HTTP `url` or a `command` Codex starts.
 */
export interface McpServer {
  name: string;
  url?: string;
  /** Sent as "Authorization: Bearer …". Kept in local settings and omitted from UI responses. */
  bearerToken?: string;
  command?: string;
  args?: string[];
  /** Environment for `command`; secret like the token. */
  env?: Record<string, string>;
}

/** What pages see of an McpServer: no secrets. */
export interface McpServerView {
  name: string;
  url?: string;
  command?: string;
  args?: string[];
  hasToken: boolean;
  envKeys: string[];
}

/** One MCP server as one PC's Codex sees it. `managed`: added in Youhaness (else from that PC's own config.toml). */
export interface McpStatus {
  name: string;
  managed: boolean;
  tools: string[];
  auth: "unknown" | "unsupported" | "notLoggedIn" | "bearerToken" | "oAuth";
  error: string | null;
}

/** One folder of a PC, for choosing a project folder. `path` null = the PC's starting places. */
export interface FolderListing {
  path: string | null;
  parent: string | null;
  /** Home, Desktop, Documents, drives: shown beside the folders. */
  places: Array<{ name: string; path: string }>;
  folders: Array<{ name: string; path: string; git: boolean }>;
}
