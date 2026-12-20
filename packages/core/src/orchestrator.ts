import { setLocale, t as translate } from "./i18n.ts";
import { defaultPreferences, isLanguage, type AppPreferences, type Locale, type NotificationKind } from "./preferences.ts";
import { EventEmitter } from "node:events";
import type { CodexClient } from "./codex/client.ts";
import type { RateLimitSnapshot } from "./codex/protocol.ts";
import { type ApprovalDecision, type DynamicToolCallParams, type DynamicToolCallResponse, type ThreadItem } from "./codex/protocol.ts";
import type { IncomingNotification, IncomingRequest } from "./codex/rpc.ts";
import { type ByteRange, type FileData, type Host } from "./host.ts";
import type { Memory } from "./memory.ts";
import * as approvals from './orchestrator/approvals.ts';
import type { OrchestratorContext } from './orchestrator/context.ts';
import * as filesModule from './orchestrator/files.ts';
import * as integrations from './orchestrator/integrations.ts';
import * as notifications from './orchestrator/notifications.ts';
import * as recovery from './orchestrator/recovery.ts';
import * as runners from './orchestrator/runners.ts';
import * as routinesModule from './orchestrator/schedules.ts';
import { id, LOCAL_RUNNER, OrchestratorOptions, PendingApproval, Runner, SCHEDULE_MS } from './orchestrator/shared.ts';
import * as stateModule from './orchestrator/state.ts';
import * as threads from './orchestrator/threads.ts';
import * as tools from './orchestrator/tools.ts';
import * as turns from './orchestrator/turns.ts';
import * as uploadsModule from './orchestrator/uploads.ts';
import { MemorySettings, type Settings } from "./settings.ts";
import type { Store } from "./store.ts";
import type { AccountState, AllowRule, ApprovalChange, Attachment, Author, Diagnostics, FolderListing, LibraryItem, McpServer, McpServerView, McpStatus, Message, ModelChoice, ModelOption, OutputFile, PendingInput, Project, Routine, RoutineActor, RoutineOp, RoutineRun, RoutineRunView, RunnerInfo, SearchHit, Snapshot, Thread, ThreadReview, ThreadState, UiEvent, Upload } from "./types.ts";
export { allowRuleOf, codexTrouble, formFields, HISTORY_PAGE, LOCAL_RUNNER, OfflineError, prUrlOf, UploadGoneError, WORKING_RECOVERY_MS } from './orchestrator/shared.ts';
export type { OrchestratorOptions } from './orchestrator/shared.ts';

/** Composition root. Implementation modules receive typed capability adapters, never this class. */
export class Orchestrator extends EventEmitter {
  private readonly context: OrchestratorContext;

  readonly store: Store;

  private runners = new Map<string, Runner>();

  private approvals = new Map<string, PendingApproval>();

  /** Active drains only; waiting inputs live on the stored thread. */
  private queues = new Map<string, Promise<unknown>>();

  private background = new Map<symbol, string | undefined>();

  private reviews = new Map<string, Promise<unknown>>();

  /** Turns already reported complete, in case turn/completed beats the turn/start response. */
  private finishedTurns = new Set<string>();

  /** Coordinator turns the guard already stopped, so one turn hands off only once. */
  private guardedTurns = new Set<string>();

  /** Coordinator turns that already started a thread through spawn_thread. */
  private spawningTurns = new Set<string>();

  /**
   * The person's latest message to a coordinator, until its turn ends or a thread starts from it.
   * Only this becomes a thread on its own: a turn about a thread's report never re-delegates an
   * old request.
   */
  private undelegated = new Map<string, string>();

  /** Workers' running turns: when they started and the files their reports attached. */
  private turnOutputs = new Map<string, { since: number; files: Set<string> }>();

  /** Workers that handed off to a new thread and are archived when their turn ends. */
  private closingThreads = new Set<string>();

  private readonly settings: Settings;

  /** Answers to recent tool calls by call id, so a call asked again more than once is not done twice. */
  private toolResults: Map<string, DynamicToolCallResponse>;

  private scheduling = false;

  /** Failures Youhaness told threads about, for the diagnostics screen (since the last restart). */
  private problems: Array<{ ts: number; threadId: string; text: string }> = [];

  private prCheckedAt = 0;


  /** Turning it on also answers the thread's waiting approval requests. */
  private approvalDepth = 0;



  // ─────────────────────────────── stalled turns ───────────────────────────────

  /** What each working thread's turn last showed, and the items it has open (a running command). */
  private turnActivity = new Map<string, { turnId: string; at: number; open: Set<string> }>();

  /** How many times in a row a thread's turn was restarted for going quiet. */
  private stallRestarts = new Map<string, number>();






  /** Messages whose files are still being saved: the same message sent again meanwhile is the same message. */
  private taken = new Set<string>();

  private uploadsBusy = new Set<string>();

  /** Recent file-change items by id, so their approval can show what would change. */
  private fileChanges = new Map<string, ApprovalChange[]>();

  constructor(private readonly opts: OrchestratorOptions) {
    super();
    const owner = this;
    this.context = {
      get store() { return owner.store; },
      get runners() { return owner.runners; }, set runners(value) { owner.runners = value; },
      get approvals() { return owner.approvals; }, set approvals(value) { owner.approvals = value; },
      get queues() { return owner.queues; }, set queues(value) { owner.queues = value; },
      get background() { return owner.background; }, set background(value) { owner.background = value; },
      get reviews() { return owner.reviews; }, set reviews(value) { owner.reviews = value; },
      get finishedTurns() { return owner.finishedTurns; }, set finishedTurns(value) { owner.finishedTurns = value; },
      get guardedTurns() { return owner.guardedTurns; }, set guardedTurns(value) { owner.guardedTurns = value; },
      get spawningTurns() { return owner.spawningTurns; }, set spawningTurns(value) { owner.spawningTurns = value; },
      get undelegated() { return owner.undelegated; }, set undelegated(value) { owner.undelegated = value; },
      get turnOutputs() { return owner.turnOutputs; }, set turnOutputs(value) { owner.turnOutputs = value; },
      get closingThreads() { return owner.closingThreads; }, set closingThreads(value) { owner.closingThreads = value; },
      get settings() { return owner.settings; },
      get toolResults() { return owner.toolResults; }, set toolResults(value) { owner.toolResults = value; },
      get scheduling() { return owner.scheduling; }, set scheduling(value) { owner.scheduling = value; },
      get problems() { return owner.problems; }, set problems(value) { owner.problems = value; },
      get prCheckedAt() { return owner.prCheckedAt; }, set prCheckedAt(value) { owner.prCheckedAt = value; },
      get approvalDepth() { return owner.approvalDepth; }, set approvalDepth(value) { owner.approvalDepth = value; },
      get turnActivity() { return owner.turnActivity; }, set turnActivity(value) { owner.turnActivity = value; },
      get stallRestarts() { return owner.stallRestarts; }, set stallRestarts(value) { owner.stallRestarts = value; },
      get taken() { return owner.taken; }, set taken(value) { owner.taken = value; },
      get uploadsBusy() { return owner.uploadsBusy; }, set uploadsBusy(value) { owner.uploadsBusy = value; },
      get fileChanges() { return owner.fileChanges; }, set fileChanges(value) { owner.fileChanges = value; },
      get quietCheckMs() { return owner.quietCheckMs; },
      get opts() { return owner.opts; },
      tick: (...args) => this.tick(...args),
      nextDueAt: (...args) => this.nextDueAt(...args),
      addRunner: (...args) => this.addRunner(...args),
      removeRunner: (...args) => this.removeRunner(...args),
      renameRunner: (...args) => this.renameRunner(...args),
      runnerInfo: (...args) => this.runnerInfo(...args),
      connectRunner: (...args) => this.connectRunner(...args),
      connectNow: (...args) => this.connectNow(...args),
      runningTurns: (...args) => this.runningTurns(...args),
      busy: (...args) => this.busy(...args),
      pendingApprovalCount: (...args) => this.pendingApprovalCount(...args),
      pendingApprovalIds: (...args) => this.pendingApprovalIds(...args),
      track: (...args) => this.track(...args),
      disconnectRunner: (...args) => this.disconnectRunner(...args),
      reconcileTurns: (...args) => this.reconcileTurns(...args),
      markInterrupted: (...args) => this.markInterrupted(...args),
      runnerIdOf: (...args) => this.runnerIdOf(...args),
      runner: (...args) => this.runner(...args),
      runnerIdOfThread: (...args) => this.runnerIdOfThread(...args),
      runnerOfThread: (...args) => this.runnerOfThread(...args),
      codexOf: (...args) => this.codexOf(...args),
      hostOf: (...args) => this.hostOf(...args),
      movable: (...args) => this.movable(...args),
      pickRunner: (...args) => this.pickRunner(...args),
      moveThread: (...args) => this.moveThread(...args),
      runnerFor: (...args) => this.runnerFor(...args),
      coordinatorRunnerId: (...args) => this.coordinatorRunnerId(...args),
      mapProjectFolder: (...args) => this.mapProjectFolder(...args),
      threadMoveInfo: (...args) => this.threadMoveInfo(...args),
      requestThreadMove: (...args) => this.requestThreadMove(...args),
      backgroundFor: (...args) => this.backgroundFor(...args),
      cancelThreadMove: (...args) => this.cancelThreadMove(...args),
      applyThreadMove: (...args) => this.applyThreadMove(...args),
      snapshot: (...args) => this.snapshot(...args),
      history: (...args) => this.history(...args),
      fileHistory: (...args) => this.fileHistory(...args),
      savePrompt: (...args) => this.savePrompt(...args),
      deletePrompt: (...args) => this.deletePrompt(...args),
      reorderPrompts: (...args) => this.reorderPrompts(...args),
      promptsChanged: (...args) => this.promptsChanged(...args),
      updatePendingInput: (...args) => this.updatePendingInput(...args),
      refreshUsage: (...args) => this.refreshUsage(...args),
      refreshCodexDefaults: (...args) => this.refreshCodexDefaults(...args),
      refreshAccount: (...args) => this.refreshAccount(...args),
      refreshModels: (...args) => this.refreshModels(...args),
      login: (...args) => this.login(...args),
      createProject: (...args) => this.createProject(...args),
      sendUserMessage: (...args) => this.sendUserMessage(...args),
      saveUploads: (...args) => this.saveUploads(...args),
      writeUploads: (...args) => this.writeUploads(...args),
      keepThumbnail: (...args) => this.keepThumbnail(...args),
      uploadRunner: (...args) => this.uploadRunner(...args),
      beginUpload: (...args) => this.beginUpload(...args),
      uploadPart: (...args) => this.uploadPart(...args),
      writeUploadPart: (...args) => this.writeUploadPart(...args),
      takeUpload: (...args) => this.takeUpload(...args),
      completedUpload: (...args) => this.completedUpload(...args),
      spawnFromUser: (...args) => this.spawnFromUser(...args),
      deleteProject: (...args) => this.deleteProject(...args),
      deleteProjectNow: (...args) => this.deleteProjectNow(...args),
      deleteThread: (...args) => this.deleteThread(...args),
      deleteThreadNow: (...args) => this.deleteThreadNow(...args),
      renameThread: (...args) => this.renameThread(...args),
      approvalTransaction: (...args) => this.approvalTransaction(...args),
      setAlwaysAllow: (...args) => this.setAlwaysAllow(...args),
      setAlwaysAllowNow: (...args) => this.setAlwaysAllowNow(...args),
      archiveThread: (...args) => this.archiveThread(...args),
      pinThread: (...args) => this.pinThread(...args),
      resumeThread: (...args) => this.resumeThread(...args),
      updateProject: (...args) => this.updateProject(...args),
      reorderProjects: (...args) => this.reorderProjects(...args),
      moveProject: (...args) => this.moveProject(...args),
      search: (...args) => this.search(...args),
      library: (...args) => this.library(...args),
      deleteShared: (...args) => this.deleteShared(...args),
      review: (...args) => this.review(...args),
      reviewOn: (...args) => this.reviewOn(...args),
      readFile: (...args) => this.readFile(...args),
      threadRoot: (...args) => this.threadRoot(...args),
      mergeThread: (...args) => this.mergeThread(...args),
      createPullRequest: (...args) => this.createPullRequest(...args),
      listFolders: (...args) => this.listFolders(...args),
      pickFolder: (...args) => this.pickFolder(...args),
      mcpServers: (...args) => this.mcpServers(...args),
      syncMcp: (...args) => this.syncMcp(...args),
      syncMcpEverywhere: (...args) => this.syncMcpEverywhere(...args),
      mcpState: (...args) => this.mcpState(...args),
      saveMcp: (...args) => this.saveMcp(...args),
      removeMcp: (...args) => this.removeMcp(...args),
      mcpLogin: (...args) => this.mcpLogin(...args),
      finishLogin: (...args) => this.finishLogin(...args),
      diagnostics: (...args) => this.diagnostics(...args),
      updateApp: (...args) => this.updateApp(...args),
      refreshCodex: (...args) => this.refreshCodex(...args),
      hostCall: (...args) => this.hostCall(...args),
      memoryFiles: (...args) => this.memoryFiles(...args),
      writeMemory: (...args) => this.writeMemory(...args),
      deleteMemory: (...args) => this.deleteMemory(...args),
      setThreadModel: (...args) => this.setThreadModel(...args),
      interrupt: (...args) => this.interrupt(...args),
      resolveApproval: (...args) => this.resolveApproval(...args),
      resolveApprovalNow: (...args) => this.resolveApprovalNow(...args),
      respondApproval: (...args) => this.respondApproval(...args),
      answerDecision: (...args) => this.answerDecision(...args),
      chooseDecision: (...args) => this.chooseDecision(...args),
      setThreadState: (...args) => this.setThreadState(...args),
      memoryOf: (...args) => this.memoryOf(...args),
      activityOf: (...args) => this.activityOf(...args),
      heard: (...args) => this.heard(...args),
      orphaned: (...args) => this.orphaned(...args),
      recoverWorking: (...args) => this.recoverWorking(...args),
      checkQuietTurns: (...args) => this.checkQuietTurns(...args),
      restartQuietTurn: (...args) => this.restartQuietTurn(...args),
      withNewInstructions: (...args) => this.withNewInstructions(...args),
      deliver: (...args) => this.deliver(...args),
      drain: (...args) => this.drain(...args),
      acceptInput: (...args) => this.acceptInput(...args),
      deliverNow: (...args) => this.deliverNow(...args),
      ensureCodexThread: (...args) => this.ensureCodexThread(...args),
      prepareThread: (...args) => this.prepareThread(...args),
      chatSoFar: (...args) => this.chatSoFar(...args),
      forkThread: (...args) => this.forkThread(...args),
      runSchedules: (...args) => this.runSchedules(...args),
      runRoutine: (...args) => this.runRoutine(...args),
      startRoutine: (...args) => this.startRoutine(...args),
      routineOp: (...args) => this.routineOp(...args),
      cancelWake: (...args) => this.cancelWake(...args),
      watchPr: (...args) => this.watchPr(...args),
      checkPullRequests: (...args) => this.checkPullRequests(...args),
      spawnWorker: (...args) => this.spawnWorker(...args),
      outputsOf: (...args) => this.outputsOf(...args),
      attachTurnOutputs: (...args) => this.attachTurnOutputs(...args),
      onNotification: (...args) => this.onNotification(...args),
      onItem: (...args) => this.onItem(...args),
      onServerRequest: (...args) => this.onServerRequest(...args),
      guardCoordinator: (...args) => this.guardCoordinator(...args),
      withPersonsWords: (...args) => this.withPersonsWords(...args),
      personsRequest: (...args) => this.personsRequest(...args),
      imagesForRequest: (...args) => this.imagesForRequest(...args),
      delegateFallback: (...args) => this.delegateFallback(...args),
      callTool: (...args) => this.callTool(...args),
      arrived: (...args) => this.arrived(...args),
      taking: (...args) => this.taking(...args),
      rememberToolResult: (...args) => this.rememberToolResult(...args),
      agentAuthor: (...args) => this.agentAuthor(...args),
      projectDefault: (...args) => this.projectDefault(...args),
      applyUsage: (...args) => this.applyUsage(...args),
      mustThread: (...args) => this.mustThread(...args),
      addMessage: (...args) => this.addMessage(...args),
      updateMessage: (...args) => this.updateMessage(...args),
      setState: (...args) => this.setState(...args),
      noteCompaction: (...args) => this.noteCompaction(...args),
      touchThread: (...args) => this.touchThread(...args),
      emitUi: (...args) => this.emitUi(...args),
      emit: (...args) => this.emit(...args),
    };
    this.store = opts.store;
    routinesModule.normalizeSchedules(this.store);
    // One-time IDs for older queues, without writes on snapshot/read paths.
    for (const t of this.store.threads) for (const input of t.pendingInputs ?? []) if (!input.id) {
      input.id = id("input");
      this.store.touch();
    }
    this.settings = opts.settings ?? new MemorySettings();
    
    // The local app runs Codex itself, so its turns end with it. Say so and offer to pick the work
    // up again. A surviving Codex process can reconcile its turns on reconnect.
    if (!opts.preserveRunningTurns) for(const t of this.store.threads){
      if(t.pendingFiles) void this.attachTurnOutputs(t).catch(()=>{ /* Keep the recorded files for recovery. */ });
    }
    if (!opts.preserveRunningTurns) this.markInterrupted(() => true, translate("orchestrator.the_app_restarted_and_interrupted_the_work"));
    for (const t of this.store.threads) if (t.activeTurnId) {
      const open = this.store.messagesOf(t.id).filter((m) => ["command", "tool"].includes(m.activity?.kind ?? "") && ["running", "inProgress"].includes(m.activity?.status ?? "")).map((m) => m.id.replace(/^msg_/, ""));
      if (open.length) this.turnActivity.set(t.id, { turnId: t.activeTurnId, at: Date.now(), open: new Set(open) });
    }
    this.toolResults = new Map(this.settings.get<Array<[string, DynamicToolCallResponse]>>("tools.recent") ?? []);
    if (opts.timers === false) return;
    const watch = setInterval(() => this.checkQuietTurns(), this.quietCheckMs);
    (watch as { unref?: () => void }).unref?.();
    const schedules = setInterval(() => void this.tick().catch(() => {}), SCHEDULE_MS);
    (schedules as { unref?: () => void }).unref?.();
  }

  private get quietCheckMs(): number { return recovery.quietCheckMs(this.context); }
  tick(now: number | undefined = undefined): Promise<void> { return recovery.tick(this.context, now); }
  nextDueAt(now: number | undefined = undefined): number | null { return recovery.nextDueAt(this.context, now); }
  /** Keep Antigravity projects usable even on PCs without Codex. */
  enableLocalHost(host: Host, name: string) {
    const info = this.addRunner(LOCAL_RUNNER, name);
    const runner = this.runners.get(LOCAL_RUNNER)!;
    runner.host = host;
    info.online = true;
    this.emitUi({ type: "runner", runner: info });
    for (const t of this.store.threads) if (t.pendingInputs?.length) void this.drain(t);
  }

  addRunner(runnerId: string, name: string): RunnerInfo { return runners.addRunner(this.context, runnerId, name); }
  removeRunner(runnerId: string): void { return runners.removeRunner(this.context, runnerId); }
  renameRunner(runnerId: string, name: string): void { return runners.renameRunner(this.context, runnerId, name); }
  runnerInfo(runnerId: string): RunnerInfo | undefined { return runners.runnerInfo(this.context, runnerId); }
  connectRunner(runnerId: string, link: { codex: CodexClient; host: Host; fresh: boolean; name?: string; appVersion?: string | null; instance?: string }): Promise<void> { return runners.connectRunner(this.context, runnerId, link); }
  private connectNow(runnerId: string, link: { codex: CodexClient; host: Host; fresh: boolean; name?: string; appVersion?: string | null; instance?: string }): Promise<void> { return runners.connectNow(this.context, runnerId, link); }
  runningTurns(): number { return runners.runningTurns(this.context); }
  busy(): boolean { return runners.busy(this.context); }
  pendingApprovalCount(): number { return runners.pendingApprovalCount(this.context); }
  pendingApprovalIds(): string[] { return runners.pendingApprovalIds(this.context); }
  private track<T>(promise: Promise<T>, threadId?: string): Promise<T> { return runners.track<T>(this.context, promise, threadId); }
  disconnectRunner(runnerId: string): void { return runners.disconnectRunner(this.context, runnerId); }
  private reconcileTurns(r: Runner, codex: CodexClient): Promise<void> { return runners.reconcileTurns(this.context, r, codex); }
  private markInterrupted(which: (t: Thread) => boolean, note: string): void { return runners.markInterrupted(this.context, which, note); }
  private runnerIdOf(project: Project | undefined): string { return runners.runnerIdOf(this.context, project); }
  private runner(runnerId: string | undefined): Runner { return runners.runner(this.context, runnerId); }
  private runnerIdOfThread(t: Thread): string { return runners.runnerIdOfThread(this.context, t); }
  private runnerOfThread(t: Thread): Runner { return runners.runnerOfThread(this.context, t); }
  private codexOf(r: Runner): CodexClient { return runners.codexOf(this.context, r); }
  private hostOf(r: Runner): Host { return runners.hostOf(this.context, r); }
  private movable(t: Thread): boolean { return runners.movable(this.context, t); }
  private pickRunner(prefer?: string): Runner | null { return runners.pickRunner(this.context, prefer); }
  private moveThread(t: Thread, to: Runner): void { return runners.moveThread(this.context, t, to); }
  private runnerFor(t: Thread): Runner | null { return runners.runnerFor(this.context, t); }
  private coordinatorRunnerId(t: Thread): string | undefined { return runners.coordinatorRunnerId(this.context, t); }
  mapProjectFolder(projectId: string, runnerId: string, path: string): Promise<void> { return threads.mapProjectFolder(this.context, projectId, runnerId, path); }
  threadMoveInfo(threadId: string): Promise<import("./types.ts").ThreadMoveInfo> { return threads.threadMoveInfo(this.context, threadId); }
  requestThreadMove(threadId: string, runnerId: string, afterTurn: boolean | undefined = undefined, acceptLocalChanges: boolean | undefined = undefined): Promise<void> { return threads.requestThreadMove(this.context, threadId, runnerId, afterTurn, acceptLocalChanges); }
  private backgroundFor(threadId: string): boolean { return threads.backgroundFor(this.context, threadId); }
  cancelThreadMove(threadId: string): void { return threads.cancelThreadMove(this.context, threadId); }
  private applyThreadMove(t: Thread): void { return threads.applyThreadMove(this.context, t); }
  private systemLanguage: Locale = "ko";

  get preferences(): AppPreferences {
    const language = this.settings.get("language");
    return {
      language: isLanguage(language) ? language : defaultPreferences.language,
      onboardingDone: this.settings.get("onboardingDone") ?? false,
      notifications: { ...defaultPreferences.notifications, ...this.settings.get<AppPreferences["notifications"]>("notifications") },
    };
  }

  setSystemLanguage(system: Locale): void {
    if (system !== "ko" && system !== "en" && system !== "ja") return;
    this.systemLanguage = system;
    this.applyLanguage();
  }

  setLanguage(language: unknown, system: Locale): void {
    if (!isLanguage(language)) return;
    this.settings.set("language", language);
    this.setSystemLanguage(system);
    this.emitUi({ type: "preferences", preferences: this.preferences });
  }

  private applyLanguage(): void {
    const language = this.preferences.language;
    const locale = language === "system" ? this.systemLanguage : language;
    setLocale(locale);
    this.emit("locale", locale);
    const local = this.runners.get(LOCAL_RUNNER);
    if (local && local.info.name !== translate("local.this_pc")) {
      local.info.name = translate("local.this_pc");
      this.emitUi({ type: "runner", runner: local.info });
    }
  }

  finishOnboarding(): void {
    this.settings.set("onboardingDone", true);
    this.emitUi({ type: "preferences", preferences: this.preferences });
  }

  setNotifications(kind: NotificationKind, enabled: boolean): void {
    if (!Object.hasOwn(defaultPreferences.notifications, kind) || typeof enabled !== "boolean") return;
    this.settings.set("notifications", { ...this.preferences.notifications, [kind]: enabled });
    this.emitUi({ type: "preferences", preferences: this.preferences });
  }

  get backupSettings(): Settings { return this.settings; }

  publishRestore(): void {
    this.applyLanguage();
    this.emitUi({ type: "snapshot", snapshot: this.snapshot() });
  }

  codexStatus?: import("./types.ts").CodexStatus;
  checkCodex?: () => Promise<void>;

  setCodexStatus(status: import("./types.ts").CodexStatus): void {
    this.codexStatus = status;
    this.emitUi({ type: "codexStatus", status });
  }

  snapshot(): Snapshot { return { ...stateModule.snapshot(this.context), preferences: this.preferences, codexStatus: this.codexStatus }; }
  history(threadId: string, beforeId?: string, limit: number | undefined = undefined): { messages: Message[]; hasMore: boolean } { return stateModule.history(this.context, threadId, beforeId, limit); }
  fileHistory(threadId: string, beforeId?: string, limit: number | undefined = undefined) { return stateModule.fileHistory(this.context, threadId, beforeId, limit); }
  savePrompt(input: { id?: string; title: string; body: string; projectId?: string }): void { return stateModule.savePrompt(this.context, input); }
  deletePrompt(promptId: string): void { return stateModule.deletePrompt(this.context, promptId); }
  reorderPrompts(ids: string[]): void { return stateModule.reorderPrompts(this.context, ids); }
  private promptsChanged(): void { return stateModule.promptsChanged(this.context); }
  updatePendingInput(threadId: string, inputId: string, action: "edit" | "delete" | "up" | "down", text?: string): void { return turns.updatePendingInput(this.context, threadId, inputId, action, text); }
  refreshUsage(runnerId?: string): Promise<void> { return runners.refreshUsage(this.context, runnerId); }
  refreshCodexDefaults(runnerId?: string): Promise<void> { return runners.refreshCodexDefaults(this.context, runnerId); }
  refreshAccount(runnerId?: string): Promise<AccountState> { return runners.refreshAccount(this.context, runnerId); }
  refreshModels(runnerId?: string): Promise<ModelOption[]> { return runners.refreshModels(this.context, runnerId); }
  login(method: "chatgpt" | "chatgptDeviceCode" | undefined = undefined, runnerId?: string): Promise<AccountState> { return runners.login(this.context, method, runnerId); }
  createProject(input: { engine?: Project["engine"]; name: string; repoPath?: string; repoUrl?: string; instructions?: string; runnerId?: string }): Promise<Project> { return threads.createProject(this.context, input); }
  sendUserMessage(threadId: string, text: string, uploads: Upload[] | undefined = undefined, clientId?: string, steer = false): Promise<void> {
    return turns.sendUserMessage(this.context, threadId, text, uploads, clientId, steer);
  }
  private saveUploads(thread: Thread, uploads: Upload[]): Promise<Attachment[]> { return uploadsModule.saveUploads(this.context, thread, uploads); }
  private writeUploads(thread: Thread, uploads: Upload[]): Promise<Attachment[]> { return uploadsModule.writeUploads(this.context, thread, uploads); }
  private keepThumbnail(projectId: string, file: string, attachment: Attachment, value: unknown): Promise<void> { return uploadsModule.keepThumbnail(this.context, projectId, file, attachment, value); }
  private uploadRunner(thread: Thread): Runner { return uploadsModule.uploadRunner(this.context, thread); }
  beginUpload(to: { threadId: string } | { projectId: string }, name: string, mime: string, size: number, thumb?: Upload["thumb"]): Promise<{ id: string; chunk: number }> { return uploadsModule.beginUpload(this.context, to, name, mime, size, thumb); }
  uploadPart(uploadId: string, offset: number, bytes: Uint8Array): Promise<{ received: number; done: boolean }> { return uploadsModule.uploadPart(this.context, uploadId, offset, bytes); }
  private writeUploadPart(uploadId: string, offset: number, bytes: Uint8Array): Promise<{ received: number; done: boolean }> { return uploadsModule.writeUploadPart(this.context, uploadId, offset, bytes); }
  private takeUpload(uploadId: string, thread: Thread): Attachment { return uploadsModule.takeUpload(this.context, uploadId, thread); }
  private completedUpload(uploadId: string, thread: Thread) { return uploadsModule.completedUpload(this.context, uploadId, thread); }
  spawnFromUser(projectId: string, text: string, uploads: Upload[] | undefined = undefined, clientId?: string): Promise<Thread | null> { return threads.spawnFromUser(this.context, projectId, text, uploads, clientId); }
  deleteProject(projectId: string): void { return threads.deleteProject(this.context, projectId); }
  private deleteProjectNow(projectId: string): void { return threads.deleteProjectNow(this.context, projectId); }
  deleteThread(threadId: string): void { return threads.deleteThread(this.context, threadId); }
  private deleteThreadNow(threadId: string): void { return threads.deleteThreadNow(this.context, threadId); }
  renameThread(threadId: string, title: string): void { return threads.renameThread(this.context, threadId, title); }
  private approvalTransaction<T>(fn: () => T): T { return approvals.approvalTransaction<T>(this.context, fn); }
  setAlwaysAllow(threadId: string, on: boolean): void { return approvals.setAlwaysAllow(this.context, threadId, on); }
  private setAlwaysAllowNow(threadId: string, on: boolean): void { return approvals.setAlwaysAllowNow(this.context, threadId, on); }
  archiveThread(threadId: string, archived: boolean): void { return threads.archiveThread(this.context, threadId, archived); }
  pinThread(threadId: string, pinned: boolean): void { return threads.pinThread(this.context, threadId, pinned); }
  resumeThread(threadId: string): Promise<void> { return threads.resumeThread(this.context, threadId); }
  updateProject(projectId: string, patch: { filePin?: { key: string; pinned: boolean }; name?: string; instructions?: string; defaults?: Project["defaults"]; allow?: AllowRule[]; mcpOff?: string[]; pinned?: boolean; routines?: Array<Partial<Routine>> }): void { return threads.updateProject(this.context, projectId, patch); }
  reorderProjects(ids: string[]): void { return threads.reorderProjects(this.context, ids); }
  moveProject(projectId: string, to: { repoPath?: string; repoUrl?: string }): Promise<void> { return threads.moveProject(this.context, projectId, to); }
  search(q: string, limit: number | undefined = undefined): SearchHit[] { return stateModule.search(this.context, q, limit); }
  library(projectId: string): Promise<LibraryItem[]> { return filesModule.library(this.context, projectId); }
  deleteShared(projectId: string, path: string | null): Promise<void> { return filesModule.deleteShared(this.context, projectId, path); }
  review(threadId: string): Promise<ThreadReview> { return integrations.review(this.context, threadId); }
  private reviewOn(thread: Thread, host: Host): ReturnType<Host["review"]> { return integrations.reviewOn(this.context, thread, host); }
  readFile(ref: { projectId: string; file: string; thumb?: boolean } | { threadId: string; path: string } | { projectId: string; shared: string }, range?: ByteRange): Promise<FileData | null> { return filesModule.readFile(this.context, ref, range); }
  threadRoot(threadId: string): string | null { return filesModule.threadRoot(this.context, threadId); }
  mergeThread(threadId: string): Promise<string> { return integrations.mergeThread(this.context, threadId); }
  createPullRequest(threadId: string): Promise<string> { return integrations.createPullRequest(this.context, threadId); }
  listFolders(runnerId: string, path: string | null): Promise<FolderListing> { return runners.listFolders(this.context, runnerId, path); }
  pickFolder(runnerId: string): Promise<string | null> { return runners.pickFolder(this.context, runnerId); }
  private mcpServers(): McpServer[] { return integrations.mcpServers(this.context); }
  private syncMcp(r: Runner): Promise<void> { return integrations.syncMcp(this.context, r); }
  private syncMcpEverywhere(): Promise<void> { return integrations.syncMcpEverywhere(this.context); }
  mcpState(): Promise<{ servers: McpServerView[]; status: Record<string, McpStatus[] | { error: string }> }> { return integrations.mcpState(this.context); }
  saveMcp(input: McpServer, opts: { previousName?: string; keepSecrets?: boolean } | undefined = undefined): Promise<void> { return integrations.saveMcp(this.context, input, opts); }
  removeMcp(name: string): Promise<void> { return integrations.removeMcp(this.context, name); }
  mcpLogin(runnerId: string, name: string): Promise<string> { return integrations.mcpLogin(this.context, runnerId, name); }
  finishLogin(runnerId: string, url: string): Promise<string> { return integrations.finishLogin(this.context, runnerId, url); }
  diagnostics(runnerId: string): Promise<Diagnostics> { return integrations.diagnostics(this.context, runnerId); }
  updateApp(runnerId: string): Promise<void> { return integrations.updateApp(this.context, runnerId); }
  refreshCodex(runnerId: string): Promise<string> { return integrations.refreshCodex(this.context, runnerId); }
  private hostCall<T>(runnerId: string, fn: (h: Host) => Promise<T>): Promise<T> { return integrations.hostCall<T>(this.context, runnerId, fn); }
  memoryFiles(projectId: string): Array<{ name: string; content: string }> { return integrations.memoryFiles(this.context, projectId); }
  writeMemory(projectId: string, name: string, content: string): void { return integrations.writeMemory(this.context, projectId, name, content); }
  deleteMemory(projectId: string, name: string): void { return integrations.deleteMemory(this.context, projectId, name); }
  setThreadModel(threadId: string, model: string | null, effort: string | null): void { return turns.setThreadModel(this.context, threadId, model, effort); }
  interrupt(threadId: string): Promise<void> { return turns.interrupt(this.context, threadId); }
  resolveApproval(approvalId: string, decision: ApprovalDecision | "acceptForProject", note?: string, content?: Record<string, unknown>): void { return approvals.resolveApproval(this.context, approvalId, decision, note, content); }
  private resolveApprovalNow(approvalId: string, decision: ApprovalDecision | "acceptForProject", note?: string, content?: Record<string, unknown>): void { return approvals.resolveApprovalNow(this.context, approvalId, decision, note, content); }
  private respondApproval(a: PendingApproval, decision: ApprovalDecision, content?: Record<string, unknown>): void { return approvals.respondApproval(this.context, a, decision, content); }
  answerDecision(decisionId: string, text: string): Promise<void> { return approvals.answerDecision(this.context, decisionId, text); }
  chooseDecision(decisionId: string, choice: number): Promise<void> { return approvals.chooseDecision(this.context, decisionId, choice); }
  seeCompletion(id:string, at:number, seen:boolean) {
    const t = this.store.thread(id);
    if (!t || t.kind !== "worker" || t.archived || t.state !== "done" || t.activeTurnId || !t.completion || t.completion.at !== at || !!t.completion.seen === seen) return;
    t.completion.seen = seen;
    this.touchThread(t);
  }
  setThreadState(threadId: string, state: ThreadState): void { return approvals.setThreadState(this.context, threadId, state); }
  memoryOf(projectId: string): Memory { return integrations.memoryOf(this.context, projectId); }
  private activityOf(thread: Thread, turnId: string) { return recovery.activityOf(this.context, thread, turnId); }
  private heard(thread: Thread, turnId: string | undefined, item?: { id: string; done: boolean }): void { return recovery.heard(this.context, thread, turnId, item); }
  private orphaned(thread: Thread): boolean { return recovery.orphaned(this.context, thread); }
  private recoverWorking(now: number): void { return recovery.recoverWorking(this.context, now); }
  private checkQuietTurns(now?: number): void { return recovery.checkQuietTurns(this.context, now); }
  private restartQuietTurn(thread: Thread, turnId: string): Promise<void> { return recovery.restartQuietTurn(this.context, thread, turnId); }
  private withNewInstructions(thread: Thread, text: string): string { return turns.withNewInstructions(this.context, thread, text); }
  private deliver(thread: Thread, text: string, images: string[] | undefined = undefined, input: PendingInput | undefined = undefined): Promise<void> { return turns.deliver(this.context, thread, text, images, input); }
  private drain(thread: Thread): Promise<void> { return turns.drain(this.context, thread); }
  private acceptInput(thread: Thread, input: PendingInput): void { return turns.acceptInput(this.context, thread, input); }
  private deliverNow(thread: Thread, runner: Runner, input: PendingInput): Promise<void | false> { return turns.deliverNow(this.context, thread, runner, input); }
  private ensureCodexThread(thread: Thread, runner: Runner, shared: string | null | undefined = undefined): Promise<string> { return turns.ensureCodexThread(this.context, thread, runner, shared); }
  private prepareThread(thread: Thread, project: Project, runner: Runner): Promise<void> { return turns.prepareThread(this.context, thread, project, runner); }
  private chatSoFar(coord: Thread): string | Promise<string> { return turns.chatSoFar(this.context, coord); }
  forkThread(threadId: string, upto?: { messageId: string; before?: boolean }): Promise<Thread> { return threads.forkThread(this.context, threadId, upto); }
  runSchedules(now: number | undefined = undefined): Promise<void> { return recovery.runSchedules(this.context, now); }
  /** Starts a run (a due slot when `now` is given, else "run now") and returns its thread, or the open run that held it; throws when nothing started. */
  async runRoutine(projectId: string, routineId: string, now: number | undefined = undefined): Promise<Thread> {
    const { result, thread } = await this.startRoutine(projectId, routineId, now === undefined ? {} : { at: now });
    if (thread) return thread;
    throw new Error(translate("schedule.not_started", { result }));
  }
  /** Starts a run or says why not (see RoutineStartResult). */
  startRoutine(projectId: string, routineId: string, opts: { at?: number; requestId?: string; revision?: number } = {}): Promise<routinesModule.RoutineOutcome> { return routinesModule.startRoutine(this.context, projectId, routineId, opts); }
  /** One routine change from a page ("person") or an agent tool ("agent"). Throws ScheduleError. */
  routineOp(projectId: string, op: RoutineOp, by: RoutineActor = "person"): Routine | undefined { return routinesModule.routineOp(this.context, projectId, op, by); }
  resolveRoutineRun(threadId: string, action: "retry" | "close"): Promise<"retried" | "closed" | "changed" | "none"> { return routinesModule.resolveRoutineRun(this.context, threadId, action); }
  routineRuns(projectId: string, routineId: string, before?: number, limit?: number): { runs: RoutineRunView[]; hasMore: boolean } { return routinesModule.routineRuns(this.store, projectId, routineId, before, limit); }
  cancelWake(threadId: string): void { return recovery.cancelWake(this.context, threadId); }
  watchPr(threadId: string, url: string | null): void { return recovery.watchPr(this.context, threadId, url); }
  private checkPullRequests(): Promise<void> { return recovery.checkPullRequests(this.context); }
  private spawnWorker(
    project: Project,
    title: string,
    task: string,
    parent: Thread,
    opts: { from: "user" | "coordinator"; via?: Thread; code?: boolean; routineRun?: RoutineRun; model?: string | null; effort?: string | null; images?: string[]; attachments?: Attachment[]; userText?: string },
  ): Promise<Thread> { return threads.spawnWorker(this.context, project, title, task, parent, opts); }
  private outputsOf(thread: Thread, text: string, attached: string[]): Promise<{ outputs: OutputFile[]; outside: string[] }> { return filesModule.outputsOf(this.context, thread, text, attached); }
  private attachTurnOutputs(thread: Thread): Promise<void> { return filesModule.attachTurnOutputs(this.context, thread); }
  private onNotification(runnerId: string, { method, params }: IncomingNotification): void { return notifications.onNotification(this.context, runnerId, { method, params }); }
  private onItem(thread: Thread, item: ThreadItem, completed: boolean, turnId: string): void { return notifications.onItem(this.context, thread, item, completed, turnId); }
  private onServerRequest(runnerId: string, req: IncomingRequest): Promise<void> { return approvals.onServerRequest(this.context, runnerId, req); }
  private guardCoordinator(coord: Thread, turnId: string, violation: string): void { return notifications.guardCoordinator(this.context, coord, turnId, violation); }
  private withPersonsWords(coordinator: Thread, task: string): string { return notifications.withPersonsWords(this.context, coordinator, task); }
  private personsRequest(thread: Thread): string | undefined { return notifications.personsRequest(this.context, thread); }
  private imagesForRequest(thread: Thread, text: string | undefined = undefined): string[] { return notifications.imagesForRequest(this.context, thread, text); }
  private delegateFallback(coord: Thread, spec: { title: string; task: string; kind: "code" | "research" } | null): void { return notifications.delegateFallback(this.context, coord, spec); }
  private callTool(call: DynamicToolCallParams): Promise<DynamicToolCallResponse> { return tools.callTool(this.context, call); }
  private arrived(threadId: string, clientId: string | undefined): boolean { return stateModule.arrived(this.context, threadId, clientId); }
  private taking<T>(clientId: string | undefined, f: () => Promise<T>): Promise<T> { return stateModule.taking<T>(this.context, clientId, f); }
  private rememberToolResult(callId: string, answer: DynamicToolCallResponse): void { return stateModule.rememberToolResult(this.context, callId, answer); }
  private agentAuthor(thread: Thread): Author { return stateModule.agentAuthor(this.context, thread); }
  private projectDefault(thread: Thread): ModelChoice { return stateModule.projectDefault(this.context, thread); }
  private applyUsage(runner: Runner, snap: RateLimitSnapshot | null | undefined): void { return stateModule.applyUsage(this.context, runner, snap); }
  private mustThread(threadId: string): Thread { return stateModule.mustThread(this.context, threadId); }
  private addMessage(threadId: string, author: Author, text: string, extra: Partial<Message> | undefined = undefined): Message { return stateModule.addMessage(this.context, threadId, author, text, extra); }
  private updateMessage(m: Message, patch: Partial<Message>): void { return stateModule.updateMessage(this.context, m, patch); }
  private setState(thread: Thread, state: ThreadState): void { return stateModule.setState(this.context, thread, state); }
  private noteCompaction(thread: Thread): void { return stateModule.noteCompaction(this.context, thread); }
  private touchThread(thread: Thread): void { return stateModule.touchThread(this.context, thread); }
  private emitUi(e: UiEvent): void { return stateModule.emitUi(this.context, e); }
}
