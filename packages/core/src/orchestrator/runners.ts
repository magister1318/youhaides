import { sessionEngine } from "./shared.ts";
import { t as translate } from "../i18n.ts";
import type { CodexClient } from "../codex/client.ts";
import type { IncomingNotification, IncomingRequest } from "../codex/rpc.ts";
import { type Host } from "../host.ts";
import type { AccountState, FolderListing, ModelOption, Project, RunnerInfo, Thread } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { isCloud, LOCAL_RUNNER, NO_ACCOUNT, OfflineError, Runner } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'acceptInput'
  | 'addMessage'
  | 'addRunner'
  | 'applyThreadMove'
  | 'applyUsage'
  | 'approvals'
  | 'background'
  | 'codexOf'
  | 'connectNow'
  | 'coordinatorRunnerId'
  | 'disconnectRunner'
  | 'drain'
  | 'emit'
  | 'emitUi'
  | 'hostCall'
  | 'markInterrupted'
  | 'movable'
  | 'moveThread'
  | 'onNotification'
  | 'onServerRequest'
  | 'pickRunner'
  | 'reconcileTurns'
  | 'refreshAccount'
  | 'refreshCodexDefaults'
  | 'refreshModels'
  | 'refreshUsage'
  | 'runner'
  | 'runnerIdOf'
  | 'runnerIdOfThread'
  | 'runners'
  | 'runningTurns'
  | 'setState'
  | 'store'
  | 'syncMcp'
  | 'touchThread'
  | 'track'
  | 'updateMessage'
>;

// ───────────────────────────────── PCs ─────────────────────────────────

  /** Registers a PC, connected or not. */
export function addRunner(ctx: Context, runnerId: string, name: string): RunnerInfo {
  const existing = ctx.runners.get(runnerId);
  if (existing) return existing.info;
  const info: RunnerInfo = {
    id: runnerId,
    name,
    online: false,
    seenAt: Date.now(),
    account: { ...NO_ACCOUNT },
    models: [],
    codexDefaults: { model: null, effort: null, version: null },
  };
  ctx.runners.set(runnerId, { info, codex: null, host: null, loaded: new Set(), connection: 0 });
  ctx.emitUi({ type: "runner", runner: info });
  return info;
}

export function removeRunner(ctx: Context, runnerId: string): void {
  if (ctx.store.projects.some((p) => ctx.runnerIdOf(p) === runnerId)) throw new Error(translate("runners.a_project_still_uses_this_pc_it"));
  ctx.disconnectRunner(runnerId);
  ctx.runners.delete(runnerId);
  ctx.emitUi({ type: "runnerRemoved", id: runnerId });
}

export function renameRunner(ctx: Context, runnerId: string, name: string): void {
  const r = ctx.runner(runnerId);
  if (!name.trim()) return;
  r.info.name = name.trim().slice(0, 40);
  ctx.emitUi({ type: "runner", runner: r.info });
}

export function runnerInfo(ctx: Context, runnerId: string): RunnerInfo | undefined {
  return ctx.runners.get(runnerId)?.info;
}

/**
   * A PC connected. `fresh` means its app-server is not the one it had before (it restarted),
   * so turns it was running are gone and its threads must be resumed again.
   */
export function connectRunner(ctx: Context, runnerId: string, link: { codex: CodexClient; host: Host; fresh: boolean; name?: string; appVersion?: string | null; instance?: string }): Promise<void> {
  return ctx.track(ctx.connectNow(runnerId, link));
}

export async function connectNow(ctx: Context, runnerId: string, link: { codex: CodexClient; host: Host; fresh: boolean; name?: string; appVersion?: string | null; instance?: string }): Promise<void> {
  ctx.addRunner(runnerId, link.name ?? runnerId);
  const r = ctx.runners.get(runnerId)!;
  r.connection++;
  r.instance = link.instance;
  if (link.name) r.info.name = link.name;
  if (r.codex !== link.codex) {
    r.unsubscribe?.();
    const onNote = (n: IncomingNotification) => ctx.onNotification(runnerId, n);
    const onReq = (q: IncomingRequest) => void ctx.onServerRequest(runnerId, q);
    link.codex.on("notification", onNote);
    link.codex.on("request", onReq);
    r.unsubscribe = () => {
      link.codex.off("notification", onNote);
      link.codex.off("request", onReq);
    };
  }
  r.codex = link.codex;
  r.host = link.host;
  let voided = false;
  for (const [aid, a] of ctx.approvals) {
    if (sessionEngine(ctx.store.thread(a.threadId)?.codexThreadId)) continue;
    if (a.runnerId !== runnerId || (!link.fresh && (!a.instance || !link.instance || a.instance === link.instance))) continue;
    ctx.approvals.delete(aid);
    voided = true;
    const thread = ctx.store.thread(a.threadId);
    if (thread) {
      ctx.addMessage(a.threadId, "system", translate("runners.codex_restarted_on_the_pc_and_the"));
      if (thread.state === "blocked") ctx.setState(thread, a.stateBefore);
    }
    ctx.emitUi({ type: "approvalResolved", id: aid });
  }
  if (link.fresh) {
    r.loaded.clear();
    ctx.markInterrupted((t) => ctx.runnerIdOfThread(t) === runnerId && !sessionEngine(t.codexThreadId), translate("runners.codex_restarted_on_interrupting_work_in_progress", { name: r.info.name }));
  } else {
    // Codex kept going while detached from the orchestrator.
    r.ready = ctx.reconcileTurns(r, link.codex).catch(() => {});
    await r.ready;
  }
  Object.assign(r.info, { online: true, seenAt: Date.now(), appVersion: link.appVersion ?? null });
  r.info.codexDefaults.version = link.codex.version;
  ctx.emitUi({ type: "runner", runner: r.info });
  for (const t of ctx.store.threads) if (t.pendingMove) ctx.applyThreadMove(t);
  for (const t of ctx.store.threads) if (t.pendingInputs?.length) void ctx.drain(t);
  await Promise.allSettled([ctx.refreshAccount(runnerId), ctx.refreshModels(runnerId), ctx.refreshCodexDefaults(runnerId), ctx.refreshUsage(runnerId), ctx.syncMcp(r)]);
}

/** Pending inputs remain stored while the runner reconnects. */
export function runningTurns(ctx: Context): number {
  const waiting = new Set([...ctx.approvals.values()].map((a) => a.threadId));
  return ctx.store.threads.filter((t) => t.activeTurnId && !waiting.has(t.id) && ctx.runners.get(ctx.runnerIdOfThread(t))?.info.online).length;
}

export function busy(ctx: Context): boolean { return ctx.background.size > 0 || ctx.runningTurns() > 0; }

export function pendingApprovalCount(ctx: Context): number { return ctx.approvals.size; }

export function pendingApprovalIds(ctx: Context): string[] { return [...ctx.approvals.keys()]; }

/** A single lifetime for work started outside the host's awaited request. */
export function track<T>(ctx: Context, promise: Promise<T>, threadId?: string): Promise<T> {
  const key = Symbol();
  ctx.background.set(key, threadId);
  ctx.emit("busy");
  return promise.finally(() => {
    ctx.background.delete(key);
    if (threadId) { const t = ctx.store.thread(threadId); if (t?.pendingMove) ctx.applyThreadMove(t); }
    // Recovery measures idle time after the last background task, too.
    const thread = threadId && ctx.store.thread(threadId);
    if (thread) ctx.touchThread(thread);
    ctx.emit("busy");
  });
}

/** A PC went away. Deliveries to its threads wait until it is back. */
export function disconnectRunner(ctx: Context, runnerId: string): void {
  const r = ctx.runners.get(runnerId);
  if (!r || !r.codex) return;
  r.unsubscribe?.();
  r.unsubscribe = undefined;
  r.codex = null;
  r.host = null;
  r.connection++;
  Object.assign(r.info, { online: false, seenAt: Date.now() });
  ctx.emitUi({ type: "runner", runner: r.info });
}

/**
   * After reconnecting Codex: learn which threads the PC's Codex still has loaded, and settle turns
   * that ended while detached. Turns still running carry on; their approvals and tool
   * calls are asked again by the runner.
   */
export async function reconcileTurns(ctx: Context, r: Runner, codex: CodexClient): Promise<void> {
  r.loaded.clear();
  for (const id of await codex.listLoadedThreads()) r.loaded.add(id);
  for (const t of ctx.store.threads) {
    if (!t.codexThreadId || sessionEngine(t.codexThreadId) || ctx.runnerIdOfThread(t) !== r.info.id) continue;
    const head = t.pendingInputs?.[0];
    if (head && (head.delivery || (!head.waitForTurn && !t.activeTurnId && r.loaded.has(t.codexThreadId)))) {
      // The PC may have accepted start/steer before the orchestrator stored its answer. Compare
      // history with the durable pre-send marker before draining, including finished turns.
      // A failed read leaves the marker intact so drain retries reconciliation, not input.
      const sent = head.delivery;
      const turns = await codex.readTurns(t.codexThreadId, sent?.afterTurnId ?? null);
      const before = sent?.afterTurnId ? turns.findIndex((turn) => turn.id === sent.afterTurnId) : -1;
      const accepted = !sent ? turns.find((turn) => turn.status === "inProgress")
        : sent.kind === "start"
          ? turns.find((_turn, i) => sent.afterTurnId === null || (before >= 0 && i > before))
          : turns.find((turn) => turn.id === sent.afterTurnId && turn.items?.some((it) => it.type === "userMessage" && !sent.userMessageIds.includes(it.id)));
      if (accepted) {
        // The PC's history settles a routine delivery that was held as unknown.
        if (t.routineRun?.attention) {
          delete t.routineRun.attention;
          if (t.state === "blocked") t.state = "working";
        }
        t.pendingInput = head;
        if (accepted.status === "inProgress") {
          t.activeTurnId = accepted.id;
          if (!t.archived && t.state !== "blocked") ctx.setState(t, "working");
        } else {
          t.activeTurnId = null;
          delete t.pendingInput;
          if (t.state === "working") ctx.setState(t, accepted.status === "failed" ? "failed" : "idle");
        }
        ctx.acceptInput(t, head);
      } else if (!t.routineRun?.attention) {
        delete head.delivery;
        ctx.store.touch();
        ctx.store.flush();
      }
      // A held routine delivery the history does not show stays held: the person decides.
      if (t.routineRun?.attention) continue;
    }
    if (!t.activeTurnId) continue;
    const status = r.loaded.has(t.codexThreadId) ? await codex.threadStatus(t.codexThreadId).catch(() => "unknown") : "notLoaded";
    if (status === "active" || status === "unknown") continue;
    delete t.pendingInput;
    for (const m of ctx.store.messagesOf(t.id)) if (m.partial) ctx.updateMessage(m, { partial: false });
    if (status === "notLoaded") {
      Object.assign(t, { activeTurnId: null, state: "idle", interrupted: true });
      ctx.addMessage(t.id, "system", translate("runners.this_task_didnt_resume_on_select_resume", { name: r.info.name }));
      ctx.touchThread(t);
    } else {
      t.activeTurnId = null;
      ctx.setState(t, t.state === "working" || t.state === "blocked" ? "idle" : t.state);
    }
  }
}

export function markInterrupted(ctx: Context, which: (t: Thread) => boolean, note: string): void {
  for (const t of ctx.store.threads) {
    if (!t.activeTurnId || !which(t)) continue;
    Object.assign(t, { activeTurnId: null, state: "idle", interrupted: true });
    ctx.addMessage(t.id, "system", note);
    ctx.touchThread(t);
  }
}

export function runnerIdOf(ctx: Context, project: Project | undefined): string {
  return project?.runnerId ?? LOCAL_RUNNER;
}

export function runner(ctx: Context, runnerId: string | undefined): Runner {
  const r = ctx.runners.get(runnerId ?? ctx.runners.keys().next().value ?? LOCAL_RUNNER);
  if (!r) throw new OfflineError(translate("runners.no_pc_is_connected"));
  return r;
}

/** A thread runs on its own PC once started; before that, on its project's PC (folder projects). */
export function runnerIdOfThread(ctx: Context, t: Thread): string {
  return t.runnerId ?? ctx.runnerIdOf(ctx.store.project(t.projectId));
}

export function runnerOfThread(ctx: Context, t: Thread): Runner {
  const r = ctx.runners.get(ctx.runnerIdOfThread(t));
  if (!r) throw new OfflineError(isCloud(ctx.store.project(t.projectId)) ? translate("runners.this_thread_hasnt_started_on_a_pc") : translate("runners.this_projects_pc_isnt_registered"));
  return r;
}

export function codexOf(ctx: Context, r: Runner): CodexClient {
  if (!r.codex) throw new OfflineError(translate("runners.is_disconnected", { name: r.info.name }));
  return r.codex;
}

export function hostOf(ctx: Context, r: Runner): Host {
  if (!r.host) throw new OfflineError(translate("runners.is_disconnected_turn_on_the_pc_and", { name: r.info.name }));
  return r.host;
}

/**
   * Cloud threads that can still change PCs: a coordinator any time (its context is the
   * project chat), a worker until it started (its files are on the PC it ran on).
   */
export function movable(ctx: Context, t: Thread): boolean {
  return !t.runnerPinned && isCloud(ctx.store.project(t.projectId)) && (t.kind === "coordinator" || (!t.codexThreadId && !t.cwd));
}

/** A connected PC for cloud work: `prefer` if it is on, else the least busy one. */
export function pickRunner(ctx: Context, prefer?: string): Runner | null {
  const online = [...ctx.runners.values()].filter((r) => r.codex && r.host && r.info.online);
  const busy = (r: Runner) => ctx.store.threads.filter((t) => t.activeTurnId && ctx.runnerIdOfThread(t) === r.info.id).length;
  return online.find((r) => r.info.id === prefer) ?? online.sort((a, b) => busy(a) - busy(b))[0] ?? null;
}

/** Hands a cloud thread to another PC. A coordinator starts a fresh Codex thread there with the chat so far. */
export function moveThread(ctx: Context, t: Thread, to: Runner): void {
  if (t.runnerId === to.info.id) return;
  const from = t.runnerId && ctx.runners.get(t.runnerId);
  if (from && t.codexThreadId) from.loaded.delete(t.codexThreadId);
  Object.assign(t, { runnerId: to.info.id, codexThreadId: null, activeTurnId: null, cwd: "" });
  if (from && t.kind === "coordinator") ctx.addMessage(t.id, "system", translate("runners.is_offline_continuing_on", { name: from.info.name, name2: to.info.name }));
  ctx.touchThread(t);
}

/** Null leaves the delivery in storage, with no promise or timer waiting for a PC. */
export function runnerFor(ctx: Context, t: Thread): Runner | null {
  const r = ctx.runners.get(ctx.runnerIdOfThread(t));
  const engine = ctx.store.project(t.projectId)?.engine;
  if (engine === "agy" || engine === "claude") return r?.host && r.info.online ? r : null;
  if (r?.codex && r.info.online) return r;
  if (ctx.movable(t)) {
    const alt = ctx.pickRunner(ctx.coordinatorRunnerId(t));
    if (alt?.info.online) {
      ctx.moveThread(t, alt);
      return alt;
    }
  }
  return null;
}

/** Workers of a cloud project start on the coordinator's PC when it is on, where attachments are. */
export function coordinatorRunnerId(ctx: Context, t: Thread): string | undefined {
  if (t.kind === "coordinator") return t.runnerId;
  const project = ctx.store.project(t.projectId);
  return project && ctx.store.thread(project.coordinatorThreadId)?.runnerId;
}

/** Plan usage and limits of every connected PC (or one); also kept fresh by account/rateLimits/updated. */
export async function refreshUsage(ctx: Context, runnerId?: string): Promise<void> {
  const targets = runnerId ? [ctx.runner(runnerId)] : [...ctx.runners.values()].filter((r) => r.codex);
  await Promise.all(targets.map(async (r) => ctx.applyUsage(r, (await ctx.codexOf(r).readRateLimits()).rateLimits)));
}

/** The model and effort a PC's Codex falls back to (config.toml), and its version. */
export async function refreshCodexDefaults(ctx: Context, runnerId?: string): Promise<void> {
  const r = ctx.runner(runnerId);
  const codex = ctx.codexOf(r);
  const { config } = await codex.readConfig();
  r.info.codexDefaults = { model: config.model ?? null, effort: config.model_reasoning_effort ?? null, version: codex.version };
  ctx.emitUi({ type: "runner", runner: r.info });
}

export async function refreshAccount(ctx: Context, runnerId?: string): Promise<AccountState> {
  const r = ctx.runner(runnerId);
  let res: Awaited<ReturnType<ReturnType<Context["codexOf"]>["readAccount"]>>;
  try {
    res = await ctx.codexOf(r).readAccount();
  } catch (error) {
    // Unknown is still an answer: offer the sign-in rather than "checking" forever.
    r.info.account = { ...r.info.account, checked: true };
    ctx.emitUi({ type: "runner", runner: r.info });
    throw error;
  }
  const acct = res.account;
  const account = (r.info.account = {
    ...r.info.account,
    loggedIn: acct?.type === "chatgpt",
    email: acct && "email" in acct ? (acct.email ?? null) : null,
    plan: acct && "planType" in acct ? (acct.planType ?? null) : null,
    checked: true,
  });
  if (account.loggedIn) account.pendingLogin = null;
  ctx.emitUi({ type: "runner", runner: r.info });
  return account;
}

export async function refreshModels(ctx: Context, runnerId?: string): Promise<ModelOption[]> {
  const r = ctx.runner(runnerId);
  const list = await ctx.codexOf(r).listModels();
  r.info.models = list
    .filter((m) => !m.hidden)
    .map((m) => ({
      id: m.model ?? m.id,
      displayName: m.displayName,
      description: m.description,
      efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
      defaultEffort: m.defaultReasoningEffort ?? null,
      isDefault: m.isDefault,
    }));
  ctx.emitUi({ type: "runner", runner: r.info });
  return r.info.models;
}

/** Signs a PC's Codex in to ChatGPT. The sign-in page opens on that PC. */
export async function login(ctx: Context, method: "chatgpt" | "chatgptDeviceCode" = "chatgpt", runnerId?: string): Promise<AccountState> {
  const r = ctx.runner(runnerId);
  const res = await ctx.codexOf(r).startLogin({ type: method });
  r.info.account.pendingLogin =
    res.type === "chatgpt"
      ? { loginId: res.loginId, authUrl: res.authUrl }
      : { loginId: res.loginId, verificationUrl: res.verificationUrl, userCode: res.userCode };
  ctx.emitUi({ type: "runner", runner: r.info });
  return r.info.account;
}

/** A PC's folders, for choosing a project folder. */
export function listFolders(ctx: Context, runnerId: string, path: string | null): Promise<FolderListing> {
  return ctx.hostCall(runnerId, (h) => h.listFolders(path));
}

/** The OS folder dialog on that PC's screen. */
export function pickFolder(ctx: Context, runnerId: string): Promise<string | null> {
  return ctx.hostCall(runnerId, (h) => h.pickFolder());
}
