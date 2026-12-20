import { sessionEngine, localEngine } from "./shared.ts";
import { t as translate } from "../i18n.ts";
import { wrapMessage } from "../prompts.ts";
import { moveRefusal, projectFolder } from "../threadMove.ts";
import type { AllowRule, Attachment, Message, Project, Routine, RoutineRun, Thread, Upload } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { errMsg, id, imagesOf, isCloud, LOCAL_RUNNER, OfflineError, withAttachments } from './shared.ts';
import { keepRemovedRun, legacyRoutineOps } from './schedules.ts';

type Context = Pick<OrchestratorContext,
  | 'addMessage'
  | 'applyThreadMove'
  | 'approvalTransaction'
  | 'approvals'
  | 'arrived'
  | 'background'
  | 'backgroundFor'
  | 'cancelThreadMove'
  | 'deleteProjectNow'
  | 'deleteThreadNow'
  | 'deliver'
  | 'drain'
  | 'emitUi'
  | 'hostCall'
  | 'hostOf'
  | 'mustThread'
  | 'opts'
  | 'prepareThread'
  | 'queues'
  | 'respondApproval'
  | 'routineOp'
  | 'reviewOn'
  | 'runner'
  | 'runnerIdOf'
  | 'runnerIdOfThread'
  | 'runners'
  | 'saveUploads'
  | 'sendUserMessage'
  | 'spawnWorker'
  | 'store'
  | 'taking'
  | 'touchThread'
  | 'track'
>;

// ───────────────────────── public API (used by the UI server) ─────────────────────────
export async function mapProjectFolder(ctx: Context, projectId: string, runnerId: string, path: string): Promise<void> {
  const project = ctx.store.project(projectId);
  if (!project?.repoPath) throw new Error(translate("threads.only_projects_with_a_pc_folder_can"));
  if (!path.trim()) throw new Error(translate("threads.enter_a_folder_path_on_this_pc"));
  const host = ctx.hostOf(ctx.runner(runnerId));
  const resolved = await host.resolvePath(path.trim());
  await host.listFolders(resolved).catch(() => { throw new Error(translate("threads.the_folder_doesnt_exist_on_the_destination")); });
  (project.folderMappings ??= {})[runnerId] = resolved;
  ctx.store.touch(); ctx.store.flush();
  ctx.emitUi({ type: "project", project });
}

export async function threadMoveInfo(ctx: Context, threadId: string): Promise<import("../types.ts").ThreadMoveInfo> {
  const t = ctx.mustThread(threadId), p = ctx.store.project(t.projectId)!;
  const from = ctx.runnerIdOfThread(t);
  let uncommitted: boolean | null = null, unpushed: boolean | null = null;
  const host = ctx.runners.get(from)?.host;
  if (host && t.cwd) try {
    const report = await ctx.reviewOn(t, host);
    uncommitted = report.diff?.uncommitted ?? null; unpushed = report.diff?.unpushed ?? null;
  } catch { /* An older/offline PC leaves the report explicitly unknown. */ }
  return { threadId, from, uncommitted, unpushed, targets: [...ctx.runners.values()].map(({ info }) => ({ runnerId: info.id, name: info.name, reason: moveRefusal(p, t, info, from) })) };
}

export async function requestThreadMove(ctx: Context, threadId: string, runnerId: string, afterTurn = false, acceptLocalChanges = false): Promise<void> {
  const t = ctx.mustThread(threadId), p = ctx.store.project(t.projectId)!;
  const target = ctx.runner(runnerId);
  const reason = moveRefusal(p, t, target.info, ctx.runnerIdOfThread(t));
  if (reason) throw new Error(reason);
  if (!acceptLocalChanges) throw new Error(translate("threads.local_changes_on_the_old_pc_will"));
  const working = !!t.activeTurnId || ctx.backgroundFor(t.id) || ctx.queues.has(t.id);
  if (working && !afterTurn) throw new Error(translate("threads.the_thread_cant_move_while_working_wait"));
  t.pendingMove = { runnerId, requestedAt: Date.now() };
  ctx.touchThread(t); ctx.store.flush();
  if (!working) ctx.applyThreadMove(t);
}

export function backgroundFor(ctx: Context, threadId: string): boolean { return [...ctx.background.values()].includes(threadId); }

export function cancelThreadMove(ctx: Context, threadId: string): void { const t = ctx.mustThread(threadId); delete t.pendingMove; ctx.touchThread(t); ctx.store.flush(); if (t.pendingInputs?.length) void ctx.drain(t); }

export function applyThreadMove(ctx: Context, t: Thread): void {
  if (!t.pendingMove || t.activeTurnId || ctx.queues.has(t.id) || ctx.backgroundFor(t.id) || t.pendingInputs?.[0]?.delivery) return;
  const target = ctx.runners.get(t.pendingMove.runnerId);
  const project = ctx.store.project(t.projectId);
  // An already accepted move can complete with its target offline. Its next turn waits.
  if (!target || !project || (project.repoPath && !projectFolder(project, target.info.id))) { ctx.cancelThreadMove(t.id); ctx.addMessage(t.id, "system", translate("threads.the_scheduled_move_was_canceled_because_no")); return; }
  const from = ctx.runners.get(ctx.runnerIdOfThread(t));
  const queuedMessages = new Set(t.pendingInputs?.map((input) => input.messageId));
  const history = ctx.store.page(t.id, 100, undefined, "text").messages.filter((m) => !m.activity && !m.partial && !m.cancelled && !queuedMessages.has(m.id)).slice(-40);
  let context = history.map((m) => `[${m.author}] ${m.text.slice(0, 600)}`).join("\n\n").slice(-24_000);
  const attachments = history.flatMap((m) => m.attachments ?? []).slice(-20);
  let attachmentRoom = 8000;
  const attachmentLines = attachments.flatMap((a) => { const line = `${a.name}: ${a.path}`; if (line.length > attachmentRoom) return []; attachmentRoom -= line.length + 1; return [line]; });
  if (attachmentLines.length) context += `\n<attachments>\n${attachmentLines.join("\n")}\n</attachments>`;
  if (sessionEngine(t.codexThreadId)) localEngine(ctx.opts, t.codexThreadId)?.forget(t);
  if (t.codexThreadId) from?.loaded.delete(t.codexThreadId);
  const code = t.kind === "coordinator" || !!t.worktree || t.code === true || !!project.repoPath && [project.repoPath, ...Object.values(project.folderMappings ?? {})].includes(t.cwd);
  Object.assign(t, { runnerId: target.info.id, runnerPinned: true, codexThreadId: null, activeTurnId: null, cwd: "", worktree: null, code, handover: `<handover>\nContinue this thread on a new PC. Local worktree changes from the previous PC were not transferred.\n${context}\n</handover>` });
  delete t.pendingMove; delete t.context; delete t.instructionsSeen; delete t.pendingInput;
  ctx.addMessage(t.id, "system", translate("threads.moved_from_to", { value: from?.info.name ?? translate("notifications.previous_pc"), name: target.info.name }));
  ctx.touchThread(t); ctx.store.flush();
  if (t.pendingInputs?.length) void ctx.drain(t);
}

/**
   * A folder project (`repoPath` on `runnerId`'s PC) or, without a folder, a cloud project
   * whose threads run on whichever PC is on; `repoUrl` gives it code to work on.
   */
export async function createProject(ctx: Context, input: { engine?: Project["engine"]; name: string; repoPath?: string; repoUrl?: string; instructions?: string; runnerId?: string }): Promise<Project> {
  const now = Date.now();
  const base = { ...(input.engine === "agy" || input.engine === "claude" ? { engine: input.engine } : {}), id: id("prj"), name: input.name.trim() || translate("core.untitled"), instructions: input.instructions?.trim() ?? "", coordinatorThreadId: id("thr"), createdAt: now };
  let project: Project;
  if (input.repoPath?.trim()) {
    const runner = ctx.runner(input.runnerId);
    const host = ctx.hostOf(runner);
    project = { ...base, repoPath: await host.resolvePath(input.repoPath.trim()), ...(runner.info.id !== LOCAL_RUNNER ? { runnerId: runner.info.id } : {}) };
  } else {
    const url = input.repoUrl?.trim();
    if (url && !/^(https?:\/\/|ssh:\/\/|file:\/\/|git@)[^\s]+$/.test(url)) throw new Error(translate("threads.enter_the_repository_url_as_https_github"));
    project = { ...base, ...(url ? { repoUrl: url } : {}) };
  }
  const coordinator: Thread = {
    id: project.coordinatorThreadId,
    projectId: project.id,
    kind: "coordinator",
    title: project.name,
    state: "idle",
    codexThreadId: null,
    activeTurnId: null,
    cwd: project.repoPath ?? "",
    worktree: null,
    checklist: "",
    createdAt: now,
    updatedAt: now,
  };
  ctx.store.addProject(project);
  ctx.store.addThread(coordinator);
  ctx.emitUi({ type: "project", project });
  ctx.emitUi({ type: "thread", thread: coordinator });
  return project;
}

/** "New thread" button: the person skips the coordinator and starts a thread directly. */
export async function spawnFromUser(ctx: Context, projectId: string, text: string, uploads: Upload[] = [], clientId?: string): Promise<Thread | null> {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(translate("threads.project_not_found_it_may_have_been", { projectId }));
  const coord = ctx.mustThread(project.coordinatorThreadId);
  if (ctx.arrived(coord.id, clientId)) return null;
  const attachments = await ctx.taking(clientId, () => ctx.saveUploads(coord, uploads));
  ctx.addMessage(coord.id, "user", text, { ...(attachments.length ? { attachments } : {}), ...(clientId ? { clientId } : {}) });
  const title = text.split("\n")[0]!.trim().slice(0, 40) || attachments[0]?.name || translate("core.default_task");
  return ctx.spawnWorker(project, title, withAttachments(text, attachments), coord, { from: "user", images: imagesOf(attachments), attachments, userText: text });
}

/** Removes a project from Youhaness. Files on disk (project folder, worktrees, memory) are left alone. */
export function deleteProject(ctx: Context, projectId: string): void {
  return ctx.approvalTransaction(() => ctx.deleteProjectNow(projectId));
}

export function deleteProjectNow(ctx: Context, projectId: string): void {
  const threads = new Set(ctx.store.threadsOf(projectId).map((t) => t.id));
  for (const a of ctx.approvals.values()) if (threads.has(a.threadId)) {
    try { ctx.respondApproval(a, "cancel"); } catch {}
    ctx.approvals.delete(a.id);
    ctx.emitUi({ type: "approvalResolved", id: a.id });
  }
  for (const t of ctx.store.threadsOf(projectId)) {
    const codex = ctx.runners.get(ctx.runnerIdOfThread(t))?.codex;
    if (sessionEngine(t.codexThreadId)) localEngine(ctx.opts, t.codexThreadId)?.forget(t);
    else if (codex && t.codexThreadId && t.activeTurnId) void codex.interruptTurn(t.codexThreadId, t.activeTurnId).catch(() => {});
  }
  void ctx.track(Promise.resolve(ctx.opts.thumbnailFiles?.remove(`thumb/u/${projectId}/`))).catch((error) => console.error("Removing project thumbnails:", error));
  ctx.store.removeProject(projectId);
  ctx.emitUi({ type: "projectRemoved", id: projectId });
}

/**
   * Removes a thread from Youhaness: its work stops and its conversation is gone. Its folder and
   * worktree on the PC are left alone, like a project's.
   */
export function deleteThread(ctx: Context, threadId: string): void {
  return ctx.approvalTransaction(() => ctx.deleteThreadNow(threadId));
}

export function deleteThreadNow(ctx: Context, threadId: string): void {
  const t = ctx.mustThread(threadId);
  if (t.kind === "coordinator") throw new Error(translate("threads.to_remove_the_coordinator_chat_delete_its"));
  const codex = ctx.runners.get(ctx.runnerIdOfThread(t))?.codex;
  if (sessionEngine(t.codexThreadId)) localEngine(ctx.opts, t.codexThreadId)?.forget(t);
  else if (codex && t.codexThreadId && t.activeTurnId) void codex.interruptTurn(t.codexThreadId, t.activeTurnId).catch(() => {});
  for (const a of [...ctx.approvals.values()]) {
    if (a.threadId !== t.id) continue;
    ctx.approvals.delete(a.id);
    try {
      ctx.respondApproval(a, "cancel");
    } catch {}
    ctx.emitUi({ type: "approvalResolved", id: a.id });
  }
  const removedMessages = [...ctx.store.fileMessages(t.id)];
  if (t.routineRun) keepRemovedRun(ctx, t);
  ctx.store.removeThread(t.id);
  // An upload can be referenced by several conversations; remove only this thread's own.
  const remaining = ctx.store.threadsOf(t.projectId).flatMap((other) => [...ctx.store.fileMessages(other.id)].flatMap((m) => m.attachments ?? []));
  for (const m of removedMessages) for (const a of m.attachments ?? []) {
    if (remaining.some((other) => other.url === a.url)) continue;
    if (ctx.store.threadsOf(t.projectId).some((other) => ctx.store.references(other.id, a.path) || other.pendingInputs?.some((input) => input.text.includes(a.path) || input.images.includes(a.path)))) continue;
    const file = decodeURIComponent(a.url.split("/").pop()!);
    void ctx.track(Promise.resolve(ctx.opts.thumbnailFiles?.removeOne(`thumb/u/${t.projectId}/${file}`)));
  }
  ctx.emitUi({ type: "threadRemoved", id: t.id });
}

export function renameThread(ctx: Context, threadId: string, title: string): void {
  const thread = ctx.mustThread(threadId);
  if (!title.trim()) return;
  thread.title = title.trim().slice(0, 80);
  ctx.touchThread(thread);
}

export function archiveThread(ctx: Context, threadId: string, archived: boolean): void {
  const thread = ctx.mustThread(threadId);
  if (archived && (thread.state === "working" || thread.activeTurnId || thread.pendingInputs?.length || thread.state === "blocked")) throw new Error(translate("threads.a_working_thread_cant_be_archived"));
  thread.archived = archived || undefined;
  ctx.touchThread(thread);
}

export function pinThread(ctx: Context, threadId: string, pinned: boolean): void {
  const thread = ctx.mustThread(threadId);
  if (pinned && !thread.pinnedAt) thread.pinnedAt = Math.max(Date.now(), ...ctx.store.threads.map((t) => (t.pinnedAt ?? 0) + 1));
  if (!pinned) delete thread.pinnedAt;
  ctx.touchThread(thread);
}

/** Picks up work that an app restart cut off. */
export function resumeThread(ctx: Context, threadId: string): Promise<void> {
  const thread = ctx.mustThread(threadId);
  return ctx.sendUserMessage(thread.id, translate("threads.the_app_restarted_and_interrupted_this_task"));
}

export function updateProject(ctx: Context, projectId: string, patch: { filePin?: { key: string; pinned: boolean }; name?: string; instructions?: string; defaults?: Project["defaults"]; allow?: AllowRule[]; mcpOff?: string[]; pinned?: boolean; routines?: Array<Partial<Routine>> }): void {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(translate("threads.project_not_found_it_may_have_been", { projectId }));
  if (patch.filePin !== undefined) {
    const pin = patch.filePin;
    if (!pin || typeof pin.key !== "string" || !pin.key.trim() || pin.key.length > 4096 || typeof pin.pinned !== "boolean") {
      throw new Error("Invalid file pin");
    }
    const rest = (project.filePins ?? []).filter(key => key !== pin.key);
    project.filePins = pin.pinned ? [pin.key, ...rest].slice(0, 100) : rest;
  }
  if (patch.name?.trim()) project.name = patch.name.trim();
  if (patch.instructions !== undefined) project.instructions = patch.instructions.trim();
  if (patch.defaults !== undefined) project.defaults = patch.defaults;
  if (patch.allow !== undefined) project.allow = patch.allow.length ? patch.allow : undefined;
  if (patch.mcpOff !== undefined) project.mcpOff = patch.mcpOff.length ? patch.mcpOff : undefined;
  if (patch.pinned !== undefined) project.pinned = patch.pinned || undefined;
  // Pages from before 1.5.0 send the whole list; it becomes per-routine changes (see legacyRoutineOps).
  if (patch.routines !== undefined) for (const op of legacyRoutineOps(project, patch.routines)) ctx.routineOp(project.id, op, "person");
  ctx.store.touch();
  ctx.emitUi({ type: "project", project });
}

/** The person dragged projects into this order. */
export function reorderProjects(ctx: Context, ids: string[]): void {
  ids.forEach((pid, i) => {
    const p = ctx.store.project(pid);
    if (!p || p.order === i) return;
    p.order = i;
    ctx.emitUi({ type: "project", project: p });
  });
  ctx.store.touch();
}

/**
   * Points a project at another folder (folder projects) or repository (cloud projects). The
   * coordinator starts over there with the chat so far; threads already started stay where they are.
   */
export async function moveProject(ctx: Context, projectId: string, to: { repoPath?: string; repoUrl?: string }): Promise<void> {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(translate("state.project_not_found"));
  const coord = ctx.mustThread(project.coordinatorThreadId);
  if (coord.activeTurnId) throw new Error(translate("threads.the_coordinator_is_working_make_the_change"));
  if (isCloud(project) && !project.folderNeedsReconnect) {
    const url = to.repoUrl?.trim() ?? "";
    if (url && !/^(https:\/\/|git@|ssh:\/\/)\S+$/.test(url)) throw new Error(translate("threads.repository_urls_must_start_with_https_or"));
    if (url === (project.repoUrl ?? "")) return;
    if (url) project.repoUrl = url;
    else delete project.repoUrl;
    coord.cwd = "";
  } else {
    const path = to.repoPath?.trim();
    if (!path) throw new Error(translate("threads.enter_a_folder_path"));
    const resolved = await ctx.hostCall(ctx.runnerIdOf(project), (h) => h.resolvePath(path));
    const listing = await ctx.hostCall(ctx.runnerIdOf(project), (h) => h.listFolders(resolved)).catch(() => null);
    if (!listing) throw new Error(translate("threads.that_pc_doesnt_have_a_folder_at", { resolved }));
    if (resolved === project.repoPath) return;
    project.repoPath = resolved;
    delete project.folderNeedsReconnect;
    coord.cwd = resolved;
  }
  if (sessionEngine(coord.codexThreadId)) localEngine(ctx.opts, coord.codexThreadId)?.forget(coord);
  if (coord.codexThreadId) ctx.runners.get(ctx.runnerIdOfThread(coord))?.loaded.delete(coord.codexThreadId);
  coord.codexThreadId = null;
  ctx.addMessage(coord.id, "system", translate("threads.project_location_changed_to_the_coordinator_will", { value: project.repoPath ?? project.repoUrl ?? translate("notifications.no_repo") }));
  ctx.store.touch();
  ctx.touchThread(coord);
  ctx.emitUi({ type: "project", project });
}

/**
   * A new thread that carries on from this one's conversation, to try another way without
   * losing the first. Code threads get their own worktree from the parent's branch (what the
   * parent committed comes along); others share the parent's folder. With `upto`, the
   * conversation is copied up to that message (or to just before it, to say it differently).
   */
export async function forkThread(ctx: Context, threadId: string, upto?: { messageId: string; before?: boolean }): Promise<Thread> {
  const parent = ctx.mustThread(threadId);
  if (parent.kind !== "worker") throw new Error(translate("threads.the_coordinator_chat_cant_be_forked"));
  if (parent.activeTurnId) throw new Error(translate("threads.fork_after_the_task_finishes_stop_the"));
  const project = ctx.store.project(parent.projectId)!;
  const boundary = upto ? ctx.store.message(upto.messageId) : undefined;
  if (upto && (!boundary || boundary.threadId !== parent.id)) throw new Error(translate("threads.the_message_to_fork_from_wasnt_found"));
  const now = Date.now();
  const thread: Thread = {
    ...parent,
    id: id("thr"),
    title: translate("threads.fork", { title: parent.title }).slice(0, 80),
    state: "idle",
    codexThreadId: null,
    activeTurnId: null,
    pendingInputs: undefined,
    pendingInput: undefined,
    pendingMove: undefined,
    handover: undefined,
    worktree: null,
    checklist: "",
    archived: undefined,
    pinnedAt: undefined,
    stateSince: now,
    interrupted: undefined,
    context: undefined,
    wake: undefined,
    pr: undefined,
    forkOf: parent.id,
    createdAt: now,
    updatedAt: now,
  };
  let note = "";
  if (parent.worktree && project.repoPath) {
    try {
      const host = ctx.hostOf(ctx.runner(ctx.runnerIdOfThread(parent)));
      const folder = projectFolder(project, ctx.runnerIdOfThread(parent));
      if (!folder) throw new Error(translate("threads.the_project_folder_isnt_connected_on_this"));
      thread.worktree = await host.createWorktree(folder, project.id, thread.id, thread.title, parent.worktree.branch);
      if (thread.worktree) {
        thread.cwd = thread.worktree.path;
        thread.worktree.base = parent.worktree.base;
        thread.worktree.baseBranch = parent.worktree.baseBranch;
      }
      note = translate("threads.the_new_worktree_starts_from_the_original", { branch: thread.worktree?.branch });
    } catch (err) {
      thread.worktree = null;
      note = translate("threads.a_separate_worktree_couldnt_be_created_so", { value: errMsg(err) });
    }
  } else if (isCloud(project) && parent.code) {
    thread.cwd = "";
    note = translate("threads.code_starts_from_the_repositorys_current_state");
  } else {
    note = translate("threads.this_thread_uses_the_same_folder_as");
  }
  const eligible = (m: Message) => m.text && !m.partial && !m.activity && !m.threadRef;
  const history: Message[] = [];
  if (boundary && !upto?.before && eligible(boundary)) history.push(boundary);
  pages: for await (const page of ctx.store.historyPages(parent.id, upto?.messageId)) {
    for (const m of [...page].reverse()) if (eligible(m)) {
      history.push(m);
      if (history.length >= 60) break pages;
    }
  }
  if (upto && (parent.worktree || parent.code)) note += translate("threads.code_is_unchanged_the_conversation_resumes_from");
  ctx.store.addThread(thread);
  for (const m of history.reverse()) {
    ctx.addMessage(thread.id, m.author, m.text, { ts: m.ts, ...(m.fromThreadId ? { fromThreadId: m.fromThreadId } : {}), ...(m.attachments ? { attachments: m.attachments } : {}), ...(m.outputs ? { outputs: m.outputs } : {}) });
  }
  ctx.addMessage(thread.id, "system", translate("threads.forked_from_this_thread_has_the_conversation", { title: parent.title, note }));
  ctx.emitUi({ type: "thread", thread });
  const coord = ctx.store.thread(project.coordinatorThreadId);
  if (coord) ctx.addMessage(coord.id, "system", thread.title, { threadRef: thread.id });
  return thread;
}

export async function spawnWorker(ctx: Context, project: Project, title: string, task: string, parent: Thread, opts: { from: "user" | "coordinator"; via?: Thread; code?: boolean; routineRun?: RoutineRun; model?: string | null; effort?: string | null; images?: string[]; attachments?: Attachment[]; userText?: string }): Promise<Thread> {
  const now = Date.now();
  const thread: Thread = {
    id: id("thr"),
    projectId: project.id,
    kind: "worker",
    title: title.trim() || translate("core.default_task"),
    ...(opts.routineRun ? { routineRun: opts.routineRun } : {}),
    state: "working",
    codexThreadId: null,
    activeTurnId: null,
    cwd: "",
    worktree: null,
    checklist: "",
    model: opts.model ?? null,
    effort: opts.effort ?? null,
    createdAt: now,
    updatedAt: now,
  };
  // An online folder worker appears with its worktree ready, as before. Offline workers
  // keep their preparation in the delivery, so creating one does not wait for the PC.
  thread.code = opts.code !== false && !!(project.repoPath || project.repoUrl);
  const runner = ctx.runners.get(ctx.runnerIdOf(project));
  if (opts.routineRun) {
    // A routine run exists from the moment its slot is taken: preparation happens in delivery,
    // so a failure there is recorded on the run instead of losing it.
    const r = project.routines?.find((x) => x.id === opts.routineRun!.routineId);
    if (r) r.lastThreadId = thread.id;
  } else if (project.repoPath && runner?.host && runner.info.online) {
    try {
      await ctx.track(ctx.prepareThread(thread, project, runner), thread.id);
    } catch (err) {
      // A PC lost during preparation gets the same durable delivery as one already off.
      if (runner.host && !(err instanceof OfflineError)) throw err;
    }
  }
  ctx.store.addThread(thread);
  ctx.emitUi({ type: "thread", thread });
  // The thread card in the project chat.
  ctx.addMessage(parent.id, "system", thread.title, { threadRef: thread.id });
  // A thread that hands off to a new one briefs it as itself.
  if (opts.via) {
    ctx.addMessage(thread.id, "thread", task, { fromThreadId: opts.via.id });
    void ctx.deliver(thread, wrapMessage("thread", task, opts.via), opts.images);
  } else {
    const message = ctx.addMessage(thread.id, opts.from, opts.userText ?? task, opts.attachments?.length ? { attachments: opts.attachments } : {});
    const text = wrapMessage(opts.from, task);
    void ctx.deliver(thread, text, opts.images, { text, images: opts.images ?? [], messageId: message.id, userText: opts.userText ?? task, attachmentCount: opts.attachments?.length ?? opts.images?.length ?? 0, waitForTurn: opts.from === "user" });
  }
  return thread;
}
