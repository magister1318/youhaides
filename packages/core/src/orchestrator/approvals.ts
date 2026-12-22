import { sessionEngine, localEngine } from "./shared.ts";
import { t as translate } from "../i18n.ts";
import { type ApprovalDecision, type DynamicToolCallParams } from "../codex/protocol.ts";
import type { IncomingRequest } from "../codex/rpc.ts";
import type { Approval, ThreadState } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { allowRulesOf, isAllowed, offerOf } from './allowRules.ts';
import { approvalAnswer, describeElicitation, describeFileChange, describePermissions, errMsg, formContent, formFields, id, PendingApproval } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'addMessage'
  | 'approvalDepth'
  | 'approvalTransaction'
  | 'approvals'
  | 'callTool'
  | 'codexOf'
  | 'deliver'
  | 'emitUi'
  | 'fileChanges'
  | 'mustThread'
  | 'opts'
  | 'rememberToolResult'
  | 'resolveApproval'
  | 'resolveApprovalNow'
  | 'respondApproval'
  | 'runner'
  | 'sendUserMessage'
  | 'setAlwaysAllow'
  | 'setAlwaysAllowNow'
  | 'setState'
  | 'settings'
  | 'store'
  | 'toolResults'
  | 'touchThread'
>;

export function approvalTransaction<T>(ctx: Context, fn: () => T): T {
  const apply = () => {
    const outermost = ctx.approvalDepth === 0;
    ctx.approvalDepth++;
    try { const result = fn(); if (outermost) ctx.store.flush(); return result; }
    finally { ctx.approvalDepth--; }
  };
  return apply();
}

export function setAlwaysAllow(ctx: Context, threadId: string, on: boolean): void {
  return ctx.approvalTransaction(() => ctx.setAlwaysAllowNow(threadId, on));
}

export function setAlwaysAllowNow(ctx: Context, threadId: string, on: boolean): void {
  const thread = ctx.mustThread(threadId);
  thread.alwaysAllow = on || undefined;
  ctx.touchThread(thread);
  if (!on) return;
  for (const a of [...ctx.approvals.values()]) {
    if (a.threadId !== threadId) continue;
    ctx.respondApproval(a, "acceptForSession");
    ctx.approvals.delete(a.id);
    if (thread.state === "blocked") ctx.setState(thread, a.stateBefore);
    ctx.emitUi({ type: "approvalResolved", id: a.id });
  }
}

export function resolveApproval(ctx: Context, approvalId: string, decision: ApprovalDecision | "acceptForProject", note?: string, content?: Record<string, unknown>): void {
  return ctx.approvalTransaction(() => ctx.resolveApprovalNow(approvalId, decision, note, content));
}

export function resolveApprovalNow(ctx: Context, approvalId: string, decision: ApprovalDecision | "acceptForProject", note?: string, content?: Record<string, unknown>): void {
  const a = ctx.approvals.get(approvalId);
  if (!a) return;
  if (decision === "acceptForProject") {
    const thread = ctx.store.thread(a.threadId);
    const project = thread && ctx.store.project(thread.projectId);
    if (project && a.allow) {
      const missing = allowRulesOf(a.kind, a.params).filter((r) => !isAllowed([r], project.allow));
      if (missing.length) project.allow = [...(project.allow ?? []), ...missing];
      ctx.store.touch();
      ctx.emitUi({ type: "project", project });
      for (const other of [...ctx.approvals.values()]) {
        const t = ctx.store.thread(other.threadId);
        if (other.id !== a.id && t?.projectId === project.id && other.allow && isAllowed(allowRulesOf(other.kind, other.params), project.allow)) ctx.resolveApproval(other.id, "accept");
      }
    }
    decision = "accept";
  }
  const why = decision === "decline" ? note?.trim() : "";
  if (why) void ctx.sendUserMessage(a.threadId, translate("approvals.approval_denied_reason", { why })).catch(() => {});
  // Codex's own acceptForSession only covers this exact command until its app-server restarts,
  // so "always allow" is kept on the thread and Youhaness answers the thread's later requests.
  if (decision === "acceptForSession" && !a.form && !a.url) return ctx.setAlwaysAllow(a.threadId, true);
  ctx.respondApproval(a, decision, a.form ? formContent(a.form, content ?? {}) : undefined);
  ctx.approvals.delete(approvalId);
  const thread = ctx.store.thread(a.threadId);
  if (thread && thread.state === "blocked" && ![...ctx.approvals.values()].some(other => other.threadId === thread.id)) ctx.setState(thread, a.stateBefore);
  ctx.emitUi({ type: "approvalResolved", id: approvalId });
}

export function respondApproval(ctx: Context, a: PendingApproval, decision: ApprovalDecision, content?: Record<string, unknown>): void {
  if (sessionEngine(ctx.store.thread(a.threadId)?.codexThreadId)) return localEngine(ctx.opts, ctx.store.thread(a.threadId)?.codexThreadId)?.respond(a, decision);
  const result = approvalAnswer(a, decision, content);
  ctx.codexOf(ctx.runner(a.runnerId)).rpc.respond(a.rpcId, result);
}

/** The person answers a decision card in words; the thread gets them as the answer. */
export function answerDecision(ctx: Context, decisionId: string, text: string): Promise<void> {
  const d = ctx.store.decision(decisionId);
  const answer = text.trim();
  if (!d || d.chosen !== null || d.answer || !answer) return Promise.resolve();
  d.answer = answer;
  d.withdrawn = undefined;
  ctx.store.touch();
  ctx.emitUi({ type: "decision", decision: d });
  const thread = ctx.mustThread(d.threadId);
  ctx.addMessage(thread.id, "user", `→ ${answer}`);
  return ctx.deliver(thread, `<decision id="${d.id}" question="${d.question.replace(/"/g, "'")}" answer="${answer.replace(/"/g, "'")}" />`);
}

export function chooseDecision(ctx: Context, decisionId: string, choice: number): Promise<void> {
  const d = ctx.store.decision(decisionId);
  if (!d || d.chosen !== null || d.answer) return Promise.resolve();
  d.withdrawn = undefined;
  const label = d.options[choice];
  if (label === undefined) throw new Error(translate("approvals.that_option_doesnt_exist"));
  d.chosen = choice;
  ctx.store.touch();
  ctx.emitUi({ type: "decision", decision: d });
  const thread = ctx.mustThread(d.threadId);
  ctx.addMessage(thread.id, "user", `→ ${label}`);
  return ctx.deliver(
    thread,
    `<decision id="${d.id}" question="${d.question.replace(/"/g, "'")}" chosen="${label.replace(/"/g, "'")}" />`,
  );
}

export function setThreadState(ctx: Context, threadId: string, state: ThreadState): void {
  ctx.setState(ctx.mustThread(threadId), state);
}

export async function onServerRequest(ctx: Context, runnerId: string, req: IncomingRequest): Promise<void> {
  const { id: rpcId, method, params } = req;
  const rpc = ctx.codexOf(ctx.runner(runnerId)).rpc;
  try {
    switch (method) {
      case "item/tool/call": {
        const call = params as DynamicToolCallParams;
        const answer = ctx.toolResults.get(call.callId) ?? (await ctx.callTool(call));
        ctx.rememberToolResult(call.callId, answer);
        rpc.respond(rpcId, answer);
        return;
      }
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
      case "item/permissions/requestApproval":
      case "mcpServer/elicitation/request": {
        // A reconnect can re-ask the same outstanding approval; retain its card and answer.
        if ([...ctx.approvals.values()].some((a) => a.runnerId === runnerId && a.rpcId === rpcId && (!a.instance || a.instance === ctx.runner(runnerId).instance))) return;
        const kind: Approval["kind"] =
          method === "item/fileChange/requestApproval" ? "fileChange"
          : method === "item/permissions/requestApproval" ? "permissions"
          : method === "mcpServer/elicitation/request" ? "mcpTool"
          : "command";
        const thread = ctx.store.threadByCodexId(params.threadId);
        if (!thread) return rpc.respond(rpcId, approvalAnswer({ kind, params }, "decline"));
        // A form that asks for values always goes to the person; "always allow" can't fill it in.
        const form = kind === "mcpTool" ? formFields(params.requestedSchema) : [];
        const asks = form.length > 0 || (kind === "mcpTool" && params.mode === "url");
        if (thread.alwaysAllow && !asks) return rpc.respond(rpcId, approvalAnswer({ kind, params }, "acceptForSession"));
        const allowed = ctx.store.project(thread.projectId)?.allow;
        const needed = allowRulesOf(kind, params);
        if (!asks && isAllowed(needed, allowed)) return rpc.respond(rpcId, approvalAnswer({ kind, params }, "accept"));
        const allow = offerOf(needed, allowed);
        const shown =
          kind === "command" ? { summary: params.command ?? translate("approvals.command"), reason: params.reason ?? null, cwd: params.cwd ?? thread.cwd ?? null }
          : kind === "fileChange" ? describeFileChange(ctx.fileChanges.get(params.itemId), params.grantRoot, params.reason)
          : kind === "permissions" ? { summary: describePermissions(params.permissions), reason: params.reason ?? null }
          : describeElicitation(params);
        const approval: PendingApproval = {
          id: id("apr"),
          threadId: thread.id,
          kind,
          ...shown,
          ...(allow && !asks ? { allow } : {}),
          ...(form.length ? { form } : {}),
          ...(kind === "mcpTool" && params.mode === "url" && typeof params.url === "string" ? { url: params.url } : {}),
          createdAt: Date.now(),
          runnerId,
          instance: ctx.runner(runnerId).instance,
          rpcId,
          // A request asked again after reconnecting finds the thread already blocked by it.
          stateBefore: thread.state === "blocked" ? "working" : thread.state,
          params,
        };
        ctx.approvals.set(approval.id, approval);
        ctx.setState(thread, "blocked");
        ctx.store.flush();
        const { rpcId: _r, stateBefore: _s, runnerId: _n, params: _p, instance: _i, ...ui } = approval;
        ctx.emitUi({ type: "approval", approval: ui });
        return;
      }
      default: {
        const thread = params?.threadId ? ctx.store.threadByCodexId(params.threadId) : undefined;
        if (thread) ctx.addMessage(thread.id, "system", translate("approvals.youhaness_declined_an_unsupported_codex_request", { method }), { notice: "blocked" });
        rpc.respondError(rpcId, { code: -32601, message: `Youhaness does not handle ${method} yet` });
      }
    }
  } catch (err) {
    rpc.respondError(rpcId, { code: -32000, message: errMsg(err) });
  }
}
