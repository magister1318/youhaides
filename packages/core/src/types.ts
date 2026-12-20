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

// ─────────────────────────────── schedules (see docs/SCHEDULES.md) ───────────────────────────────

export type ScheduleKind = "once" | "daily" | "weekdays" | "weekly" | "monthly";

/**
 * A calendar rule, evaluated in `zone` (IANA). A wall time skipped by daylight saving runs at the
 * next valid minute that day; a repeated one runs once, at its earlier instance.
 */
export interface ScheduleCalendar {
  kind: ScheduleKind;
  zone: string;
  /** "HH:mm", 24-hour. */
  time: string;
  /** once: the day, "YYYY-MM-DD". */
  date?: string;
  /** once: which instance of a wall time that daylight saving repeats (default earlier). */
  instance?: "earlier" | "later";
  /** weekly: weekdays, 0 = Sunday … 6 = Saturday. */
  days?: number[];
  /** monthly: day of the month 1-31, 0 = the last day. A month without that day is skipped. */
  day?: number;
  /** Optional: only in these months (1-12). Not for once. */
  months?: number[];
  /** Optional last day, inclusive, "YYYY-MM-DD" in `zone`. Not for once. */
  until?: string;
}

/** Why a schedule or a routine change was refused. Pages translate the code. */
export type ScheduleErrorCode =
  | "kind" | "zone" | "time" | "date" | "instance" | "days" | "day" | "months" | "until" | "dayNotInMonths"
  /** The rule has no run after now (a once-rule in the past, an until date passed). */
  | "noFuture"
  /** Interval routines: whole minutes, at least 15. */
  | "interval"
  /** Interval routines: the first run time is not a valid instant. */
  | "startAt"
  | "titleEmpty" | "titleTooLong" | "taskEmpty" | "taskTooLong"
  /** Same title, task and schedule as an existing routine. */
  | "duplicate"
  | "notFound"
  /** The routine changed since the page read it (revision differs); reload and try again. */
  | "changed"
  /** The routine has no future run; only deletion is possible. */
  | "ended"
  | "invalid";

/** A recurring task: on its calendar (or every `everyMinutes` from `nextAt`), a new thread starts with `task`. */
export interface Routine {
  id: string;
  title: string;
  task: string;
  /** code: the thread gets a worktree (or the repository), like spawn_thread's kind "code". */
  code: boolean;
  /**
   * Interval routines: minutes between runs (at least 15). Calendar routines keep 1440 so an older
   * app that ignores `calendar` runs them once a day.
   */
  everyMinutes: number;
  /** A calendar rule; absent for interval routines. */
  calendar?: ScheduleCalendar;
  /** The next slot. Server-owned: computed from the rule, never taken from a page. */
  nextAt: number;
  paused?: boolean;
  /** No run is left (a once-rule ran, or `until` passed). Only deletion remains. */
  ended?: boolean;
  /** Bumped on every definition change (not on runs). Server-owned. */
  revision?: number;
  createdAt?: number;
  createdBy?: RoutineActor;
  /** The latest changes, newest first, at most 5. */
  changes?: RoutineChange[];
  /** Server-owned run state. */
  lastRunAt?: number;
  lastThreadId?: string;
  /** Runs without a thread (deleted, or never created), newest first, at most 100. */
  removedRuns?: RoutineRun[];
}

export type RoutineActor = "person" | "agent";

export interface RoutineChange {
  at: number;
  by: RoutineActor;
  kind: "add" | "update" | "pause" | "resume";
}

/** Why a due slot did not start a new run: the previous run of the routine is still open. */
export type RoutineSkipReason = "pending" | "running" | "blocked" | "wake";

export interface RoutineSkip {
  at: number;
  reason: RoutineSkipReason;
}

/** How an ended run ended. Thread states, or: cancelled by a change before it started, closed by the person without sending. */
export type RoutineRunEnd = "done" | "review" | "idle" | "failed" | "cancelled" | "closed";

/** Why a run failed: its thread could not be created, its first message could not be delivered, or its turn failed. */
export type RoutineFailure = "spawn" | "delivery" | "turn";

/** One run of a routine, kept on its thread (Thread.routineRun) or in Routine.removedRuns. */
export interface RoutineRun {
  routineId: string;
  /** The routine's revision when the run was requested. */
  revision: number;
  /** The slot it serves (manual runs: when the person asked). */
  scheduledAt: number;
  requestedAt: number;
  /** "Run now" rather than a slot. */
  manual: boolean;
  /** Manual runs: the page's request id, so a resent request starts nothing new. */
  requestId?: string;
  /** Its first turn started. */
  startedAt?: number;
  endedAt?: number;
  result?: RoutineRunEnd;
  failure?: RoutineFailure;
  /** Where it ran. */
  runnerId?: string;
  engine?: Engine;
  model?: string;
  /** Slots that passed while this run was open (or missed before it), in all. */
  skipped: number;
  /** The latest of those, newest first, at most 50. */
  skips?: RoutineSkip[];
  /** When the coordinator was told this run holds later slots back (once per run). */
  notified?: number;
  /** "delivery": the first message may or may not have reached the PC; it waits for the person (retry or close). */
  attention?: "delivery";
  /** Recorded by 1.4.0 or earlier as `routineRun: true`: shown as an earlier run, never holds a slot. */
  legacy?: true;
  /** Removed runs only: the thread it had, its title, and when it was deleted. */
  threadId?: string;
  title?: string;
  removedAt?: number;
}

/** What a routine is doing (see routineStatus in schedule.ts). */
export type RoutineStatus = "scheduled" | "overdue" | "waitingPc" | "running" | "waiting" | "attention" | "failed" | "paused" | "ended";

/** What a person's "run now" (or a slot) did. Hold reasons say which open run kept it from starting. */
export type RoutineStartResult = "started" | RoutineSkipReason | "recent" | "due" | "changed" | "ended" | "paused" | "notFound" | "failed";

/** The editable part of a routine as a page or an agent sends it. Either `calendar` or `everyMinutes` + `startAt`. */
export interface RoutineDraft {
  title: string;
  task: string;
  code: boolean;
  calendar?: ScheduleCalendar | null;
  everyMinutes?: number;
  /** Interval routines: the first run (a passed time moves to the next slot on its grid). */
  startAt?: number;
}

/** One change to one routine. `revision` is the revision the page last saw; a different one is refused with "changed". */
export type RoutineOp =
  | { op: "add"; routine: RoutineDraft & { paused?: boolean } }
  | { op: "update"; id: string; revision: number; fields: Partial<RoutineDraft> }
  | { op: "pause" | "resume" | "delete"; id: string; revision?: number };

/** A run for the history list: Thread.routineRun with its thread, or a removed run. */
export interface RoutineRunView extends RoutineRun {
  threadId?: string;
  title?: string;
  /** The thread was deleted (Routine.removedRuns). */
  removed?: boolean;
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
  /** Started by a routine. 1.4.0 stored `true`; it loads as a legacy record. */
  routineRun?: RoutineRun;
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
  /** Answer to routineOp (to the asking page). The project itself arrives as a "project" event. */
  | { type: "routineOpResult"; requestId: string; projectId: string; ok: boolean; routineId?: string; code?: ScheduleErrorCode; routine?: Routine }
  /** Answer to runRoutine (to the asking page). */
  | { type: "routineRun"; requestId?: string; projectId: string; routineId: string; result: RoutineStartResult; threadId?: string }
  /** Answer to resolveRoutineRun. "none": nothing waits on the person in that thread. */
  | { type: "routineRunResolved"; threadId: string; action: "retry" | "close"; result: "retried" | "closed" | "changed" | "none" }
  /** A page of a routine's runs, newest first (answer to loadRoutineRuns). */
  | { type: "routineRuns"; projectId: string; routineId: string; before?: number; runs: RoutineRunView[]; hasMore: boolean }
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
  /** "Run now". Send a fresh requestId per click (resend the same one after a reconnect) and the revision shown. */
  | { type: "runRoutine"; projectId: string; routineId: string; requestId?: string; revision?: number }
  /** One routine change; answered with routineOpResult. A resent requestId gets the first answer. */
  | { type: "routineOp"; projectId: string; requestId: string; op: RoutineOp }
  /** A run whose first message may not have arrived (RoutineRun.attention): send it again, or close the run without sending. */
  | { type: "resolveRoutineRun"; threadId: string; action: "retry" | "close" }
  /** History of one routine, 20 per page; `before`: requestedAt of the last run shown. */
  | { type: "loadRoutineRuns"; projectId: string; routineId: string; before?: number; limit?: number }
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
