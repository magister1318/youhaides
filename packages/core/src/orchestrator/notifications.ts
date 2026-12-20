import { sessionEngine, localEngine } from "./shared.ts";
import { t as translate } from "../i18n.ts";
import { type ThreadItem } from "../codex/protocol.ts";
import type { IncomingNotification } from "../codex/rpc.ts";
import { coordinatorViolation, parseCoordinatorDecision } from "../policy.ts";
import type { Thread } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { approvalChanges, codexTrouble, describeActivity, LONG_ITEMS } from './shared.ts';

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
  | 'emit'
  | 'emitUi'
  | 'fileChanges'
  | 'finishedTurns'
  | 'guardCoordinator'
  | 'guardedTurns'
  | 'heard'
  | 'imagesForRequest'
  | 'noteCompaction'
  | 'onItem'
  | 'opts'
  | 'personsRequest'
  | 'refreshAccount'
  | 'runnerIdOfThread'
  | 'runners'
  | 'setState'
  | 'spawnWorker'
  | 'spawningTurns'
  | 'store'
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
    ctx.emitUi(params.success ? { type: "notice", message: translate("notifications.signed_in_to_on", { name: runner.info.name, name2: params.name }) } : { type: "error", message: translate("notifications.could_not_sign_in_to", { name: params.name, value: params.error ?? translate("notifications.unknown_error") }) });
    return;
  }
  if (method === "account/login/completed" || method === "account/updated") {
    if (method === "account/login/completed" && !params.success) {
      runner.info.account.pendingLogin = null;
      ctx.emitUi({ type: "error", message: translate("notifications.could_not_sign_in_to_chatgpt_try", { value: params.error ?? translate("notifications.unknown_error") }) });
    }
    void ctx.refreshAccount(runnerId).catch(() => {});
    return;
  }
  const thread = params?.threadId ? ctx.store.threadByCodexId(params.threadId) : undefined;
  if (!thread) return;

  switch (method) {
    case "turn/plan/updated": {
      if (thread.kind === "worker" && Array.isArray(params.plan)) {
        const checklist = planStepsToChecklist(params.plan);
        if (checklist) applyNativePlanChecklist(ctx, thread, checklist);
      }
      break;
    }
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
      if (thread.kind === "worker") startTurnOutputs(ctx, thread, params.turn.id);
      if (!thread.activeTurnId) thread.stateSince = Date.now();
      thread.activeTurnId = params.turn.id;
      ctx.setState(thread, "working");
      break;
    case "turn/completed": {
      const turn = params.turn;
      const currentTurn = thread.activeTurnId === turn.id;
      const finishedWithResult = thread.kind === "worker" && currentTurn && turn.status === "completed"
        && (thread.routineRun || ctx.store.messagesOf(thread.id).some((message) => (
          message.author === "agent" && !!message.text.trim() && message.ts >= (thread.stateSince ?? thread.updatedAt)
        )));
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
      if (thread.kind === "worker" && currentTurn) {
        void ctx.track(ctx.attachTurnOutputs(thread), thread.id).catch(() => {});
      } else if (ctx.turnOutputs.get(thread.id)?.turnId === turn.id) {
        // A turn that ended after it stopped being current has no reply to attach to.
        dropTurnOutputs(ctx, thread);
      }
      if (turn.status === "failed") {
        ctx.addMessage(thread.id, "system", translate("notifications.the_task_failed", { value: sessionEngine(thread.codexThreadId) ? turn.error?.message : codexTrouble(turn.error?.message ?? translate("notifications.unknown_error")) }));
        ctx.setState(thread, "failed");
      } else if (turn.status === "interrupted") {
        if (!ctx.guardedTurns.has(turn.id)) ctx.addMessage(thread.id, "system", translate("notifications.stopped_send_a_message_to_continue"));
        ctx.setState(thread, "idle");
      } else if (thread.state === "working" || thread.state === "failed") {
        ctx.setState(thread, "idle");
      } else {
        ctx.touchThread(thread);
      }
      if (finishedWithResult && thread.state !== "blocked") ctx.emit("workerTurnFinished", thread);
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
      if (!params.willRetry) ctx.addMessage(thread.id, "system", translate("notifications.codex_error", { value: codexTrouble(params.error?.message ?? translate("notifications.unknown_error")) }));
      break;
  }
}

/**
 * Files a worker attaches belong to the turn that attached them. A turn that was stopped
 * and replaced before it completed never attaches its files, so they must not carry
 * over to the next turn's reply.
 */
function startTurnOutputs(ctx: Context, thread: Thread, turnId: string): void {
  if (ctx.turnOutputs.get(thread.id)?.turnId === turnId) return;
  dropTurnOutputs(ctx, thread);
  ctx.turnOutputs.set(thread.id, { turnId, since: Date.now(), files: new Set() });
}

function dropTurnOutputs(ctx: Context, thread: Thread): void {
  const old = ctx.turnOutputs.get(thread.id);
  if (!old) return;
  ctx.turnOutputs.delete(thread.id);
  if (thread.pendingFiles?.since === old.since) {
    delete thread.pendingFiles;
    ctx.touchThread(thread);
  }
}

export function onItem(ctx: Context, thread: Thread, item: ThreadItem, completed: boolean, turnId: string): void {
  if (item.type === "fileChange" && !completed) {
    ctx.fileChanges.set(item.id, approvalChanges((item as { changes?: unknown[] }).changes ?? []));
    while (ctx.fileChanges.size > 100) ctx.fileChanges.delete(ctx.fileChanges.keys().next().value!);
  }
  if (thread.kind === "coordinator") {
    const agy = sessionEngine(thread.codexThreadId);
    if (agy && item.type === "mcpToolCall" && item.server === "youhaness_coordinator") return;
    const violation = agy && item.type === "commandExecution" ? item.type : coordinatorViolation(item);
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
  if (item.type === "plan" && typeof item.text === "string") {
    const checklist = nativePlanToChecklist(item.text);
    if (checklist) applyNativePlanChecklist(ctx, thread, checklist);
  }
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
  if (sessionEngine(coord.codexThreadId)) localEngine(ctx.opts, coord.codexThreadId)?.cancel(coord);
  else if (coord.codexThreadId && codex) void codex.interruptTurn(coord.codexThreadId, turnId).catch(() => {});
  const request = ctx.personsRequest(coord);
  const project = ctx.store.project(coord.projectId);
  if (!project) return;
  if (!request) {
    ctx.addMessage(coord.id, "system", translate("notifications.the_coordinator_tried_to_do_the_work", { violation }), { notice: "blocked" });
    return;
  }
  const title = request.split("\n")[0]!.trim().slice(0, 40) || "Task";
  ctx.addMessage(coord.id, "system", translate("notifications.the_coordinator_tried_to_do_the_work_2", { violation }), { notice: "blocked" });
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
  return translate("notifications.original_user_message", { task, said });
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

function stepMarkOf(status: unknown): "✓" | "✱" | "○" {
  const s = String(status ?? "");
  if (/done|complete/i.test(s)) return "✓";
  if (/progress|running|active/i.test(s)) return "✱";
  return "○";
}

/** Formats structured native plan steps (Codex `turn/plan/updated`, ACP `plan`) into Youhaness checklist lines. */
export function planStepsToChecklist(
  steps: Array<{ step?: unknown; title?: unknown; content?: unknown; status?: unknown }>,
  header?: string,
): string | null {
  const lines: string[] = [];
  for (const st of steps) {
    const raw = typeof st?.step === "string" ? st.step : typeof st?.title === "string" ? st.title : typeof st?.content === "string" ? st.content : "";
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text) continue;
    lines.push(`${stepMarkOf(st?.status)} ${text}`);
  }
  if (!lines.length) return null;
  const head = header?.split(/\r?\n/)[0]?.trim() ?? "";
  return head && head.length <= 60 && !/^[✓✱○]/.test(head) ? `${head}\n${lines.join("\n")}` : lines.join("\n");
}

/** Parses native plan markdown (`agy` `update_steps` / ACP `plan` / Codex `plan` items) into Youhaness checklist lines. */
export function nativePlanToChecklist(text: string): string | null {
  let header: string | null = null;
  const steps: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m: RegExpExecArray | null;
    if ((m = /^(?:[-*•]\s+)?([✓✔])\s*(\S.*)$/.exec(line))) {
      steps.push(`✓ ${m[2]!.trim()}`);
    } else if ((m = /^(?:[-*•]\s+)?([▶✱])\s*(\S.*)$/.exec(line))) {
      steps.push(`✱ ${m[2]!.trim()}`);
    } else if ((m = /^(?:[-*•]\s+)?([○✕✗])\s*(\S.*)$/.exec(line))) {
      steps.push(`○ ${m[2]!.trim()}`);
    } else if ((m = /^(?:[-*•]\s+|\d+[.)]\s+)?\[([ xX\-~])\]\s+(.+)$/.exec(line))) {
      const flag = m[1]!;
      const mark = flag === "x" || flag === "X" ? "✓" : flag === "-" || flag === "~" ? "✱" : "○";
      steps.push(`${mark} ${m[2]!.trim()}`);
    } else if ((m = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line))) {
      steps.push(`○ ${m[1]!.trim()}`);
    } else if (!steps.length && !header) {
      const cleaned = line.replace(/^#{1,6}\s+/, "").replace(/:$/, "").trim();
      if (cleaned && cleaned.length <= 60 && !/^[✓✱○]/.test(cleaned)) header = cleaned;
    }
  }
  if (!steps.length) return null;
  return header ? `${header}\n${steps.join("\n")}` : steps.join("\n");
}

function applyNativePlanChecklist(ctx: Pick<Context, "touchThread">, thread: Thread, checklist: string): void {
  if (thread.checklistSource !== "plan" && nativePlanToChecklist(thread.checklist ?? "")) {
    return;
  }
  if (thread.checklist === checklist && thread.checklistSource === "plan") return;
  if(thread.checklist !== checklist) thread.checklistUpdatedAt = Date.now();
  thread.checklist = checklist;
  thread.checklistSource = "plan";
  ctx.touchThread(thread);
}
