import { type ThreadItem } from "../codex/protocol.ts";
import type { IncomingNotification } from "../codex/rpc.ts";
import { coordinatorViolation, parseCoordinatorDecision } from "../policy.ts";
import type { Thread } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { approvalChanges, codexTrouble, describeActivity, isCloud, LONG_ITEMS } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'activityOf'
  | 'addMessage'
  | 'agentAuthor'
  | 'applyThreadMove'
  | 'applyUsage'
  | 'attachTurnOutputs'
  | 'closingThreads'
  | 'delegateFallback'
  | 'drain'
  | 'emitUi'
  | 'fileChanges'
  | 'finishedTurns'
  | 'guardCoordinator'
  | 'guardedTurns'
  | 'heard'
  | 'imagesForRequest'
  | 'keepOutputs'
  | 'noteCompaction'
  | 'onItem'
  | 'personsRequest'
  | 'refreshAccount'
  | 'runnerIdOfThread'
  | 'runners'
  | 'setState'
  | 'spawnWorker'
  | 'spawningTurns'
  | 'store'
  | 'syncShared'
  | 'touchThread'
  | 'track'
  | 'turnActivity'
  | 'turnOutputs'
  | 'undelegated'
  | 'updateMessage'
  | 'withPersonsWords'
>;

// ??????????????????????????????? Codex events ???????????????????????????????
export function onNotification(ctx: Context, runnerId: string, { method, params }: IncomingNotification): void {
  const runner = ctx.runners.get(runnerId);
  if (!runner) return;
  if (method === "account/rateLimits/updated") {
    ctx.applyUsage(runner, params.rateLimits);
    return;
  }
  if (method === "mcpServer/oauthLogin/completed") {
    ctx.emitUi(params.success ? { type: "notice", message: `${runner.info.name}에서 ${params.name} 로그인을 마쳤습니다.` } : { type: "error", message: `${params.name} 로그인 실패: ${params.error ?? "알 수 없는 오류"}` });
    return;
  }
  if (method === "account/login/completed" || method === "account/updated") {
    if (method === "account/login/completed" && !params.success) {
      runner.info.account.pendingLogin = null;
      ctx.emitUi({ type: "error", message: `ChatGPT 로그인에 실패했습니다: ${params.error ?? "알 수 없는 오류"}. PC 창에서 다시 로그인해 주세요.` });
    }
    void ctx.refreshAccount(runnerId).catch(() => {});
    return;
  }
  const thread = params?.threadId ? ctx.store.threadByCodexId(params.threadId) : undefined;
  if (!thread) return;

  switch (method) {
    case "thread/tokenUsage/updated": {
      const u = params.tokenUsage;
      if (!u?.last) break;
      thread.context = { ...thread.context, used: u.last.totalTokens, window: u.modelContextWindow ?? null };
      ctx.touchThread(thread);
      break;
    }
    case "thread/compacted":
      ctx.noteCompaction(thread);
      break;
    case "turn/started":
      ctx.activityOf(thread, params.turn.id);
      if (thread.kind === "worker") ctx.turnOutputs.set(thread.id, { since: Date.now(), files: new Set() });
      if (!thread.activeTurnId) thread.stateSince = Date.now();
      thread.activeTurnId = params.turn.id;
      ctx.setState(thread, "working");
      break;
    case "turn/completed": {
      const turn = params.turn;
      if (ctx.turnActivity.get(thread.id)?.turnId === turn.id) ctx.turnActivity.delete(thread.id);
      if (thread.kind === "coordinator" && !ctx.guardedTurns.has(turn.id)) ctx.undelegated.delete(thread.id);
      ctx.finishedTurns.add(turn.id);
      if (thread.activeTurnId === turn.id) {
        thread.activeTurnId = null;
        delete thread.pendingInput;
      }
      for (const m of ctx.store.messagesOf(thread.id)) if (m.partial) ctx.updateMessage(m, { partial: false });
      if (ctx.closingThreads.delete(thread.id)) {
        thread.archived = true;
        ctx.touchThread(thread);
      }
      if (thread.kind === "worker") {
        void ctx.track(ctx.keepOutputs(thread), thread.id).catch(() => {});
        const project = ctx.store.project(thread.projectId);
        const runner = ctx.runners.get(ctx.runnerIdOfThread(thread));
        if (project && runner && isCloud(project)) void ctx.track(ctx.syncShared(project, runner), thread.id).catch(() => {});
        void ctx.track(ctx.attachTurnOutputs(thread), thread.id).catch(() => {});
      }
      if (turn.status === "failed") {
        ctx.addMessage(thread.id, "system", `작업이 실패했습니다: ${codexTrouble(turn.error?.message ?? "알 수 없는 오류")}`);
        ctx.setState(thread, "failed");
      } else if (turn.status === "interrupted") {
        if (!ctx.guardedTurns.has(turn.id)) ctx.addMessage(thread.id, "system", "멈췄습니다. 메시지를 보내면 이어서 합니다.");
        ctx.setState(thread, "idle");
      } else if (thread.state === "working" || thread.state === "failed") {
        ctx.setState(thread, "idle");
      } else {
        ctx.touchThread(thread);
      }
      if (thread.pendingInputs?.length) void ctx.drain(thread);
      if (thread.pendingMove) ctx.applyThreadMove(thread);
      break;
    }
    case "item/agentMessage/delta": {
      ctx.heard(thread, params.turnId);
      // Coordinator messages are structured decisions; show them once complete.
      if (thread.kind === "coordinator") break;
      const mid = `msg_${params.itemId}`;
      const existing = ctx.store.message(mid);
      if (existing) ctx.updateMessage(existing, { text: existing.text + params.delta });
      else ctx.addMessage(thread.id, ctx.agentAuthor(thread), params.delta, { id: mid, partial: true });
      break;
    }
    case "item/started":
    case "item/completed":
      if (params.item?.type !== "userMessage") ctx.heard(thread, params.turnId, LONG_ITEMS.has(params.item?.type) ? { id: params.item.id, done: method === "item/completed" } : undefined);
      ctx.onItem(thread, params.item as ThreadItem, method === "item/completed", params.turnId);
      break;
    case "error":
      if (!params.willRetry) ctx.addMessage(thread.id, "system", `Codex 오류: ${codexTrouble(params.error?.message ?? "알 수 없는 오류")}`);
      break;
  }
}

export function onItem(ctx: Context, thread: Thread, item: ThreadItem, completed: boolean, turnId: string): void {
  if (item.type === "fileChange" && !completed) {
    ctx.fileChanges.set(item.id, approvalChanges((item as { changes?: unknown[] }).changes ?? []));
    while (ctx.fileChanges.size > 100) ctx.fileChanges.delete(ctx.fileChanges.keys().next().value!);
  }
  if (thread.kind === "coordinator") {
    const violation = coordinatorViolation(item);
    if (violation) {
      ctx.guardCoordinator(thread, turnId, violation);
      return;
    }
  }
  if (item.type === "contextCompaction") {
    if (completed) ctx.noteCompaction(thread);
    return;
  }
  const mid = `msg_${item.id}`;
  const existing = ctx.store.message(mid);
  if (item.type === "agentMessage") {
    if (!completed) return;
    let text = (item as { text: string }).text;
    if (thread.kind === "coordinator") {
      const decision = parseCoordinatorDecision(text);
      if (decision) {
        text = decision.reply;
        if (decision.action === "delegate" && !ctx.spawningTurns.has(turnId)) ctx.delegateFallback(thread, decision.thread);
      }
    }
    if (existing) ctx.updateMessage(existing, { text, partial: false });
    else if (text) ctx.addMessage(thread.id, ctx.agentAuthor(thread), text, { id: mid });
    return;
  }
  // The project chat never shows how the coordinator thought; don't keep it.
  if (thread.kind === "coordinator" && (item.type === "reasoning" || item.type === "plan")) return;
  const activity = describeActivity(item);
  if (!activity) return;
  if (existing) ctx.updateMessage(existing, { activity });
  else ctx.addMessage(thread.id, "system", "", { id: mid, activity });
}

/**
   * The coordinator tried to do work itself. Stop that turn and give the person's latest
   * request to a new thread, which is what the coordinator should have done.
   */
export function guardCoordinator(ctx: Context, coord: Thread, turnId: string, violation: string): void {
  if (ctx.guardedTurns.has(turnId)) return;
  ctx.guardedTurns.add(turnId);
  ctx.spawningTurns.add(turnId);
  const codex = ctx.runners.get(ctx.runnerIdOfThread(coord))?.codex;
  if (coord.codexThreadId && codex) void codex.interruptTurn(coord.codexThreadId, turnId).catch(() => {});
  const request = ctx.personsRequest(coord);
  const project = ctx.store.project(coord.projectId);
  if (!project) return;
  if (!request) {
    ctx.addMessage(coord.id, "system", `코디네이터가 직접 작업하려고 해서(${violation}) 멈췄습니다.`);
    return;
  }
  const title = request.split("\n")[0]!.trim().slice(0, 40) || "Task";
  ctx.addMessage(coord.id, "system", `코디네이터가 직접 작업하려고 해서(${violation}) 멈추고 스레드로 넘겼습니다.`);
  ctx.undelegated.delete(coord.id);
  void ctx.spawnWorker(project, title, request, coord, { from: "user", images: ctx.imagesForRequest(coord, request) });
}

/**
   * A coordinator's brief plus the person's message it answers, word for word, so the brief can
   * stay short: writing a long one held up the thread card by 20s or more.
   */
export function withPersonsWords(ctx: Context, coordinator: Thread, task: string): string {
  const said = ctx.personsRequest(coordinator)?.trim();
  if (!said || task.includes(said)) return task;
  return `${task}\n\n사용자가 보낸 원문:\n${said}`;
}

export function personsRequest(ctx: Context, thread: Thread): string | undefined {
  return ctx.undelegated.get(thread.id) ?? /^<message from="user">\n([\s\S]*)\n<\/message>$/.exec(thread.pendingInput?.text ?? "")?.[1];
}

export function imagesForRequest(ctx: Context, thread: Thread, text = ctx.personsRequest(thread) ?? ""): string[] {
  const paths = new Set<string>();
  for (const t of ctx.store.threadsOf(thread.projectId)) for (const m of ctx.store.fileMessages(t.id)) for (const a of m.attachments ?? []) {
    if (a.mime.startsWith("image/") && text.includes(a.path)) paths.add(a.path);
    if (paths.size === 8) return [...paths];
  }
  return [...paths];
}

/** The coordinator decided to delegate but did not call spawn_thread; start the thread for it. */
export function delegateFallback(ctx: Context, coord: Thread, spec: { title: string; task: string; kind: "code" | "research" } | null): void {
  const project = ctx.store.project(coord.projectId);
  if (!project) return;
  const task = spec?.task ? ctx.withPersonsWords(coord, spec.task) : ctx.personsRequest(coord);
  if (!task) return;
  const title = spec?.title || task.split("\n")[0]!.trim().slice(0, 40) || "Task";
  void ctx.spawnWorker(project, title, task, coord, { from: "coordinator", code: spec ? spec.kind === "code" : false, images: ctx.imagesForRequest(coord) });
}

