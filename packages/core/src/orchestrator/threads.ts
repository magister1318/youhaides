import { wrapMessage } from "../prompts.ts";
import { moveRefusal, projectFolder } from "../threadMove.ts";
import type { AllowRule, Attachment, Message, Project, Routine, Thread, Upload } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { cleanRoutine, errMsg, id, imagesOf, isCloud, LOCAL_RUNNER, OfflineError, withAttachments } from './shared.ts';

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
  | 'dropFiles'
  | 'emitUi'
  | 'hostCall'
  | 'hostOf'
  | 'mustThread'
  | 'opts'
  | 'prepareThread'
  | 'queues'
  | 'respondApproval'
  | 'reviewOn'
  | 'runner'
  | 'runnerIdOf'
  | 'runnerIdOfThread'
  | 'runners'
  | 'saveApprovals'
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
  if (!project?.repoPath) throw new Error("PC 폴더 프로젝트에서만 연결할 수 있습니다.");
  if (!path.trim()) throw new Error("이 PC의 폴더 경로를 입력해 주세요.");
  const host = ctx.hostOf(ctx.runner(runnerId));
  const resolved = await host.resolvePath(path.trim());
  await host.listFolders(resolved).catch(() => { throw new Error("대상 PC에 이 폴더가 없습니다."); });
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
  if (!acceptLocalChanges) throw new Error("옛 PC의 로컬 변경은 옮겨지지 않습니다. 확인 후 옮겨 주세요.");
  const working = !!t.activeTurnId || ctx.backgroundFor(t.id) || ctx.queues.has(t.id);
  if (working && !afterTurn) throw new Error("작업 중에는 옮길 수 없습니다. 작업이 끝나면 옮기기를 선택해 주세요.");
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
  if (!target || !project || (project.repoPath && !projectFolder(project, target.info.id))) { ctx.cancelThreadMove(t.id); ctx.addMessage(t.id, "system", "대상 PC의 폴더 연결이 없어 이동 예약을 취소했습니다."); return; }
  const from = ctx.runners.get(ctx.runnerIdOfThread(t));
  const queuedMessages = new Set(t.pendingInputs?.map((input) => input.messageId));
  const history = ctx.store.page(t.id, 100, undefined, "text").messages.filter((m) => !m.activity && !m.partial && !m.cancelled && !queuedMessages.has(m.id)).slice(-40);
  let context = history.map((m) => `[${m.author}] ${m.text.slice(0, 600)}`).join("\n\n").slice(-24_000);
  const attachments = history.flatMap((m) => m.attachments ?? []).slice(-20);
  let attachmentRoom = 8000;
  const attachmentLines = attachments.flatMap((a) => { const line = `${a.name}: ${a.path}`; if (line.length > attachmentRoom) return []; attachmentRoom -= line.length + 1; return [line]; });
  if (attachmentLines.length) context += `\n<attachments>\n${attachmentLines.join("\n")}\n</attachments>`;
  if (t.codexThreadId) from?.loaded.delete(t.codexThreadId);
  const code = t.kind === "coordinator" || !!t.worktree || t.code === true || !!project.repoPath && [project.repoPath, ...Object.values(project.folderMappings ?? {})].includes(t.cwd);
  Object.assign(t, { runnerId: target.info.id, runnerPinned: true, codexThreadId: null, activeTurnId: null, cwd: "", worktree: null, code, handover: `<handover>\nContinue this thread on a new PC. Local worktree changes from the previous PC were not transferred.\n${context}\n</handover>` });
  delete t.pendingMove; delete t.context; delete t.instructionsSeen; delete t.pendingInput;
  ctx.addMessage(t.id, "system", `${from?.info.name ?? "이전 PC"}에서 ${target.info.name}로 옮겼습니다`);
  ctx.touchThread(t); ctx.store.flush();
  if (t.pendingInputs?.length) void ctx.drain(t);
}

/**
   * A folder project (`repoPath` on `runnerId`'s PC) or, without a folder, a cloud project
   * whose threads run on whichever PC is on; `repoUrl` gives it code to work on.
   */
export async function createProject(ctx: Context, input: { name: string; repoPath?: string; repoUrl?: string; instructions?: string; runnerId?: string }): Promise<Project> {
  const now = Date.now();
  const base = { id: id("prj"), name: input.name.trim() || "Untitled", instructions: input.instructions?.trim() ?? "", coordinatorThreadId: id("thr"), createdAt: now };
  let project: Project;
  if (input.repoPath?.trim()) {
    const runner = ctx.runner(input.runnerId);
    const host = ctx.hostOf(runner);
    project = { ...base, repoPath: await host.resolvePath(input.repoPath.trim()), ...(runner.info.id !== LOCAL_RUNNER ? { runnerId: runner.info.id } : {}) };
  } else {
    const url = input.repoUrl?.trim();
    if (url && !/^(https?:\/\/|ssh:\/\/|file:\/\/|git@)[^\s]+$/.test(url)) throw new Error("저장소 주소는 https://github.com/… 또는 git@… 형식으로 적어 주세요.");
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
  if (!project) throw new Error(`프로젝트를 찾을 수 없습니다 (${projectId}). 지워졌을 수 있습니다.`);
  const coord = ctx.mustThread(project.coordinatorThreadId);
  if (ctx.arrived(coord.id, clientId)) return null;
  const attachments = await ctx.taking(clientId, () => ctx.saveUploads(coord, uploads));
  ctx.addMessage(coord.id, "user", text, { ...(attachments.length ? { attachments } : {}), ...(clientId ? { clientId } : {}) });
  const title = text.split("\n")[0]!.trim().slice(0, 40) || attachments[0]?.name || "Task";
  return ctx.spawnWorker(project, title, withAttachments(text, attachments), coord, { from: "user", images: imagesOf(attachments), attachments, userText: text });
}

/** Removes a project from ADE. Files on disk (project folder, worktrees, memory) are left alone. */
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
  ctx.saveApprovals();
  for (const t of ctx.store.threadsOf(projectId)) {
    const codex = ctx.runners.get(ctx.runnerIdOfThread(t))?.codex;
    if (codex && t.codexThreadId && t.activeTurnId) void codex.interruptTurn(t.codexThreadId, t.activeTurnId).catch(() => {});
    ctx.dropFiles(`t/${t.id}/`);
  }
  ctx.dropFiles(`u/${projectId}/`);
  ctx.dropFiles(`s/${projectId}/`);
  ctx.dropFiles(`thumb/u/${projectId}/`, ctx.opts.thumbnailFiles ?? ctx.opts.files);
  ctx.store.removeProject(projectId);
  ctx.emitUi({ type: "projectRemoved", id: projectId });
}

/**
   * Removes a thread from ADE: its work stops and its conversation is gone. Its folder and
   * worktree on the PC are left alone, like a project's.
   */
export function deleteThread(ctx: Context, threadId: string): void {
  return ctx.approvalTransaction(() => ctx.deleteThreadNow(threadId));
}

export function deleteThreadNow(ctx: Context, threadId: string): void {
  const t = ctx.mustThread(threadId);
  if (t.kind === "coordinator") throw new Error("코디네이터 대화는 지울 수 없습니다. 프로젝트를 지워 주세요.");
  const codex = ctx.runners.get(ctx.runnerIdOfThread(t))?.codex;
  if (codex && t.codexThreadId && t.activeTurnId) void codex.interruptTurn(t.codexThreadId, t.activeTurnId).catch(() => {});
  for (const a of [...ctx.approvals.values()]) {
    if (a.threadId !== t.id) continue;
    ctx.approvals.delete(a.id);
    try {
      ctx.respondApproval(a, "cancel");
    } catch {}
    ctx.emitUi({ type: "approvalResolved", id: a.id });
  }
  ctx.saveApprovals();
  ctx.dropFiles(`t/${t.id}/`);
  const removedMessages = [...ctx.store.fileMessages(t.id)];
  ctx.store.removeThread(t.id);
  // An upload can be referenced by several conversations; remove only this thread's own.
  const remaining = ctx.store.threadsOf(t.projectId).flatMap((other) => [...ctx.store.fileMessages(other.id)].flatMap((m) => m.attachments ?? []));
  for (const m of removedMessages) for (const a of m.attachments ?? []) {
    if (remaining.some((other) => other.url === a.url)) continue;
    if (ctx.store.threadsOf(t.projectId).some((other) => ctx.store.references(other.id, a.path) || other.pendingInputs?.some((input) => input.text.includes(a.path) || input.images.includes(a.path)))) continue;
    const file = decodeURIComponent(a.url.split("/").pop()!);
    void ctx.track(Promise.resolve(ctx.opts.files?.removeOne(`u/${t.projectId}/${file}`)));
    void ctx.track(Promise.resolve((ctx.opts.thumbnailFiles ?? ctx.opts.files)?.removeOne(`thumb/u/${t.projectId}/${file}`)));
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
  if (archived && (thread.state === "working" || thread.activeTurnId || thread.pendingInputs?.length || thread.state === "blocked")) throw new Error("작업 중인 스레드는 보관할 수 없습니다.");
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
  return ctx.sendUserMessage(thread.id, "앱이 다시 시작되어 작업이 끊겼습니다. 지금까지 한 내용을 확인하고 이어서 진행해 주세요.");
}

export function updateProject(ctx: Context, projectId: string, patch: { name?: string; instructions?: string; defaults?: Project["defaults"]; allow?: AllowRule[]; mcpOff?: string[]; pinned?: boolean; routines?: Routine[] }): void {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(`프로젝트를 찾을 수 없습니다 (${projectId}). 지워졌을 수 있습니다.`);
  if (patch.name?.trim()) project.name = patch.name.trim();
  if (patch.instructions !== undefined) project.instructions = patch.instructions.trim();
  if (patch.defaults !== undefined) project.defaults = patch.defaults;
  if (patch.allow !== undefined) project.allow = patch.allow.length ? patch.allow : undefined;
  if (patch.mcpOff !== undefined) project.mcpOff = patch.mcpOff.length ? patch.mcpOff : undefined;
  if (patch.pinned !== undefined) project.pinned = patch.pinned || undefined;
  if (patch.routines !== undefined) {
    const routines = patch.routines.map(cleanRoutine);
    project.routines = routines.length ? routines : undefined;
  }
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
  if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
  const coord = ctx.mustThread(project.coordinatorThreadId);
  if (coord.activeTurnId) throw new Error("코디네이터가 일하는 중입니다. 끝난 뒤에 바꾸세요.");
  if (isCloud(project)) {
    const url = to.repoUrl?.trim() ?? "";
    if (url && !/^(https:\/\/|git@|ssh:\/\/)\S+$/.test(url)) throw new Error("저장소 주소는 https:// 또는 git@로 시작해야 합니다.");
    if (url === (project.repoUrl ?? "")) return;
    if (url) project.repoUrl = url;
    else delete project.repoUrl;
    coord.cwd = "";
  } else {
    const path = to.repoPath?.trim();
    if (!path) throw new Error("폴더 경로를 넣으세요.");
    const resolved = await ctx.hostCall(ctx.runnerIdOf(project), (h) => h.resolvePath(path));
    const listing = await ctx.hostCall(ctx.runnerIdOf(project), (h) => h.listFolders(resolved)).catch(() => null);
    if (!listing) throw new Error(`그 PC에 ${resolved} 폴더가 없습니다.`);
    if (resolved === project.repoPath) return;
    project.repoPath = resolved;
    coord.cwd = resolved;
  }
  if (coord.codexThreadId) ctx.runners.get(ctx.runnerIdOfThread(coord))?.loaded.delete(coord.codexThreadId);
  coord.codexThreadId = null;
  ctx.addMessage(coord.id, "system", `프로젝트 위치를 ${project.repoPath ?? project.repoUrl ?? "저장소 없음"}(으)로 바꿨습니다. 코디네이터는 다음 메시지부터 새 위치에서 일합니다.`);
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
  if (parent.kind !== "worker") throw new Error("코디네이터 대화는 갈래를 만들 수 없습니다.");
  if (parent.activeTurnId) throw new Error("작업이 끝난 뒤에 갈래를 만들 수 있습니다. 먼저 멈추거나 끝나기를 기다려 주세요.");
  const project = ctx.store.project(parent.projectId)!;
  const boundary = upto ? ctx.store.message(upto.messageId) : undefined;
  if (upto && (!boundary || boundary.threadId !== parent.id)) throw new Error("갈라 나올 메시지를 찾을 수 없습니다.");
  const now = Date.now();
  const thread: Thread = {
    ...parent,
    id: id("thr"),
    title: `${parent.title} (갈래)`.slice(0, 80),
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
      if (!folder) throw new Error("이 PC에 프로젝트 폴더가 연결되지 않았습니다.");
      thread.worktree = await host.createWorktree(folder, project.id, thread.id, thread.title, parent.worktree.branch);
      if (thread.worktree) {
        thread.cwd = thread.worktree.path;
        thread.worktree.base = parent.worktree.base;
        thread.worktree.baseBranch = parent.worktree.baseBranch;
      }
      note = ` 새 작업 사본(${thread.worktree?.branch})은 원래 브랜치에서 시작합니다. 커밋하지 않은 변경은 따라오지 않습니다.`;
    } catch (err) {
      thread.worktree = null;
      note = ` 작업 사본을 따로 만들지 못해 원래 스레드와 같은 폴더를 씁니다. (${errMsg(err)})`;
    }
  } else if (isCloud(project) && parent.code) {
    thread.cwd = "";
    note = " 코드는 저장소의 지금 상태에서 새로 시작합니다.";
  } else {
    note = " 원래 스레드와 같은 폴더를 씁니다.";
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
  if (upto && (parent.worktree || parent.code)) note += " 코드는 지금 상태 그대로입니다. 대화만 그 시점으로 돌아갑니다.";
  ctx.store.addThread(thread);
  for (const m of history.reverse()) {
    ctx.addMessage(thread.id, m.author, m.text, { ts: m.ts, ...(m.fromThreadId ? { fromThreadId: m.fromThreadId } : {}), ...(m.attachments ? { attachments: m.attachments } : {}), ...(m.outputs ? { outputs: m.outputs } : {}) });
  }
  ctx.addMessage(thread.id, "system", `"${parent.title}" 스레드에서 갈라져 나왔습니다. 위 대화를 이어받았으니 다른 방법을 지시해 보세요.${note}`);
  ctx.emitUi({ type: "thread", thread });
  const coord = ctx.store.thread(project.coordinatorThreadId);
  if (coord) ctx.addMessage(coord.id, "system", thread.title, { threadRef: thread.id });
  return thread;
}

export async function spawnWorker(ctx: Context, project: Project, title: string, task: string, parent: Thread, opts: { from: "user" | "coordinator"; via?: Thread; code?: boolean; model?: string | null; effort?: string | null; images?: string[]; attachments?: Attachment[]; userText?: string }): Promise<Thread> {
  const now = Date.now();
  const thread: Thread = {
    id: id("thr"),
    projectId: project.id,
    kind: "worker",
    title: title.trim() || "Task",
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
  if (project.repoPath && runner?.host && runner.info.online) {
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
