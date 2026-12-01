import { type PrStatus } from "../host.ts";
import { wrapMessage } from "../prompts.ts";
import type { Thread } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { errMsg, PR_POLL_MS, prUrlOf, STALL_MS, WORKING_RECOVERY_MS } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'activityOf'
  | 'addMessage'
  | 'applyThreadMove'
  | 'approvals'
  | 'background'
  | 'busy'
  | 'checkPullRequests'
  | 'checkQuietTurns'
  | 'cleanupDue'
  | 'cleanupStorage'
  | 'codexOf'
  | 'deliver'
  | 'emitUi'
  | 'guardedTurns'
  | 'mustThread'
  | 'opts'
  | 'orphaned'
  | 'pickRunner'
  | 'prCheckedAt'
  | 'queues'
  | 'quietCheckMs'
  | 'recoverWorking'
  | 'restartQuietTurn'
  | 'runRoutine'
  | 'runSchedules'
  | 'runnerIdOfThread'
  | 'runnerOfThread'
  | 'runners'
  | 'scheduling'
  | 'setState'
  | 'spawnWorker'
  | 'stallRestarts'
  | 'storageStatus'
  | 'store'
  | 'touchThread'
  | 'turnActivity'
>;

export function quietCheckMs(ctx: Context): number {
  return Math.min(15_000, (ctx.opts.stallMs ?? STALL_MS) / 3);
}

/** One round of what the timers do: watch quiet turns, then wakes, routines and pull requests. */
export async function tick(ctx: Context, now = Date.now()): Promise<void> {
  ctx.store.uploads.expire(now);
  ctx.recoverWorking(now);
  for (const t of ctx.store.threads) if (t.pendingMove) ctx.applyThreadMove(t);
  ctx.checkQuietTurns(now);
  await ctx.runSchedules(now);
  await ctx.opts.files?.migrateLegacy?.();
  const storage = ctx.storageStatus();
  if (storage && storage.used >= storage.budget * 0.8 && now >= ctx.cleanupDue()) await ctx.cleanupStorage(now);
}

/** When tick() next has something to do (for a host that drives it with alarms), or null. */
export function nextDueAt(ctx: Context, now = Date.now()): number | null {
  let at = Number.POSITIVE_INFINITY;
  for (const t of ctx.store.threads) if (t.wake) at = Math.min(at, t.wake.at);
  for (const p of ctx.store.projects) for (const r of p.routines ?? []) if (!r.paused) at = Math.min(at, r.nextAt);
  if (ctx.store.threads.some((t) => t.pr?.state === "open")) at = Math.min(at, ctx.prCheckedAt + PR_POLL_MS);
  if (ctx.busy()) at = Math.min(at, now + ctx.quietCheckMs);
  const storage = ctx.storageStatus();
  if (storage?.migration?.remainingFiles || storage?.migration?.pending) at = Math.min(at, now + 30_000);
  if (storage && storage.used >= storage.budget * 0.8) at = Math.min(at, ctx.cleanupDue());
  for (const t of ctx.store.threads) if (ctx.orphaned(t)) at = Math.min(at, t.updatedAt + WORKING_RECOVERY_MS);
  return at === Number.POSITIVE_INFINITY ? null : at;
}

export function activityOf(ctx: Context, thread: Thread, turnId: string) {
  let a = ctx.turnActivity.get(thread.id);
  if (!a || a.turnId !== turnId) ctx.turnActivity.set(thread.id, (a = { turnId, at: Date.now(), open: new Set() }));
  return a;
}

export function heard(ctx: Context, thread: Thread, turnId: string | undefined, item?: { id: string; done: boolean }): void {
  if (!turnId) return;
  const a = ctx.activityOf(thread, turnId);
  a.at = Date.now();
  if (item) item.done ? a.open.delete(item.id) : a.open.add(item.id);
  ctx.stallRestarts.delete(thread.id);
}

export function orphaned(ctx: Context, thread: Thread): boolean {
  return !thread.archived && thread.state === "working" && !thread.activeTurnId && !thread.pendingInputs?.length && !ctx.queues.has(thread.id)
    && ![...ctx.background.values()].includes(thread.id);
}

/** A lost preparation has no turn for the quiet-turn watchdog to inspect. */
export function recoverWorking(ctx: Context, now: number): void {
  for (const thread of ctx.store.threads) {
    if (!ctx.orphaned(thread) || now - thread.updatedAt < WORKING_RECOVERY_MS) continue;
    if (thread.pendingInput && !thread.pendingInput.recovered) {
      const input = thread.pendingInput;
      input.recovered = true;
      ctx.store.touch();
      ctx.store.flush();
      ctx.addMessage(thread.id, "system", "작업 준비가 중단되어 저장된 요청을 다시 전달합니다.");
      void ctx.deliver(thread, input.text, input.images, input);
    } else {
      ctx.addMessage(thread.id, "system", thread.pendingInput?.recovered
        ? "작업 준비가 다시 중단되어 작업을 실패로 표시했습니다. 메시지를 다시 보내 주세요."
        : "작업 준비가 중단되었고 저장된 요청을 찾을 수 없어 작업을 실패로 표시했습니다. 메시지를 다시 보내 주세요.");
      ctx.setState(thread, "failed");
    }
  }
}

/**
   * A turn whose model request never answers stays "working" forever (seen with Codex 0.164 on
   * Windows, at the start of a turn and between steps). A turn that has shown nothing for a
   * while, with no command still running and no approval waiting, is stopped and started
   * again, twice at most; after that the person is told. Turns that were running when the hub
   * restarted are watched from then on.
   */
export function checkQuietTurns(ctx: Context, now = Date.now()): void {
  const limit = ctx.opts.stallMs ?? STALL_MS;
  for (const id of ctx.turnActivity.keys()) if (!ctx.store.thread(id)?.activeTurnId) ctx.turnActivity.delete(id);
  for (const thread of ctx.store.threads) {
    const turnId = thread.activeTurnId;
    if (!turnId || thread.state !== "working") continue;
    if (!ctx.runners.get(ctx.runnerIdOfThread(thread))?.codex) continue;
    const a = ctx.activityOf(thread, turnId);
    if (a.open.size || now - a.at < limit || [...ctx.approvals.values()].some((x) => x.threadId === thread.id)) continue;
    a.at = now;
    const restarts = (ctx.stallRestarts.get(thread.id) ?? 0) + 1;
    const seconds = Math.round(limit / 1000);
    if (restarts > 2) {
      if (restarts === 3) ctx.addMessage(thread.id, "system", `Codex가 ${seconds}초 넘게 응답하지 않습니다. 멈춤을 누른 뒤 다시 보내 보고, 계속되면 PC의 ADE를 다시 시작해 주세요.`);
      ctx.stallRestarts.set(thread.id, restarts);
      continue;
    }
    ctx.stallRestarts.set(thread.id, restarts);
    ctx.addMessage(thread.id, "system", `Codex가 ${seconds}초 동안 아무 응답이 없어 이 작업을 다시 시작합니다.`);
    void ctx.restartQuietTurn(thread, turnId).catch((err) => ctx.addMessage(thread.id, "system", `다시 시작하지 못했습니다: ${errMsg(err)}. 멈춤을 누른 뒤 다시 보내 주세요.`));
  }
}

export async function restartQuietTurn(ctx: Context, thread: Thread, turnId: string): Promise<void> {
  ctx.guardedTurns.add(turnId);
  if (thread.codexThreadId) await ctx.codexOf(ctx.runnerOfThread(thread)).interruptTurn(thread.codexThreadId, turnId).catch(() => {});
  if (thread.activeTurnId === turnId) thread.activeTurnId = null;
  await ctx.deliver(thread, wrapMessage("user", "(ADE: 방금 요청에 응답이 없어 다시 시작했습니다. 위의 마지막 요청을 이어서 진행해 주세요.)"));
}

// ─────────────────────────────── schedules ───────────────────────────────

  /**
   * Wakes threads whose time came, starts routines that are due, and checks watched pull
   * requests. Runs on a timer; a run already going is not started twice.
   */
export async function runSchedules(ctx: Context, now = Date.now()): Promise<void> {
  if (ctx.scheduling) return;
  ctx.scheduling = true;
  try {
    for (const t of ctx.store.threads) {
      if (!t.wake || t.wake.at > now) continue;
      const { note } = t.wake;
      t.wake = undefined;
      ctx.touchThread(t);
      ctx.addMessage(t.id, "system", `예약한 시간이 되어 다시 깨어났습니다.${note ? ` (${note})` : ""}`);
      void ctx.deliver(t, `<wake reason="scheduled">\n${note || "The time you set with wake_me_later has come."}\n</wake>`);
    }
    for (const p of ctx.store.projects) {
      for (const r of p.routines ?? []) {
        if (r.paused || r.nextAt > now) continue;
        try {
          await ctx.runRoutine(p.id, r.id, now);
        } catch (err) {
          ctx.addMessage(p.coordinatorThreadId, "system", `반복 작업 "${r.title}"을(를) 시작하지 못했습니다: ${errMsg(err)}`);
        }
      }
    }
    if (now - ctx.prCheckedAt >= PR_POLL_MS) {
      ctx.prCheckedAt = now;
      await ctx.checkPullRequests();
    }
  } finally {
    ctx.scheduling = false;
  }
}

/** Starts a routine's thread now. A run that came due moves the routine to its next time after now, skipping runs missed while no PC was on. */
export async function runRoutine(ctx: Context, projectId: string, routineId: string, now = Date.now()): Promise<Thread> {
  const project = ctx.store.project(projectId);
  const r = project?.routines?.find((x) => x.id === routineId);
  if (!project || !r) throw new Error("반복 작업을 찾을 수 없습니다.");
  const every = r.everyMinutes * 60_000;
  if (r.nextAt <= now) r.nextAt += Math.ceil((now - r.nextAt + 1) / every) * every;
  r.lastRunAt = now;
  ctx.store.touch();
  ctx.emitUi({ type: "project", project });
  const coord = ctx.mustThread(project.coordinatorThreadId);
  const t = await ctx.spawnWorker(project, r.title, `${r.task}\n\n(반복 작업 "${r.title}"이 예약대로 시작한 스레드입니다.)`, coord, { from: "coordinator", code: r.code });
  r.lastThreadId = t.id;
  ctx.store.touch();
  ctx.emitUi({ type: "project", project });
  return t;
}

/** Clears a thread's wakeup. */
export function cancelWake(ctx: Context, threadId: string): void {
  const t = ctx.mustThread(threadId);
  t.wake = undefined;
  ctx.touchThread(t);
}

/** Starts (url) or stops (null) waking a thread for its pull request's CI failures and reviews. */
export function watchPr(ctx: Context, threadId: string, url: string | null): void {
  const t = ctx.mustThread(threadId);
  if (url === null) t.pr = undefined;
  else {
    const clean = prUrlOf(url);
    if (!clean) throw new Error(`PR 주소가 아닙니다: ${url}`);
    if (t.pr?.url !== clean) t.pr = { url: clean, state: "open", seen: [] };
    ctx.prCheckedAt = 0;
  }
  ctx.touchThread(t);
}

export async function checkPullRequests(ctx: Context): Promise<void> {
  for (const t of ctx.store.threads) {
    const pr = t.pr;
    if (!pr || pr.state !== "open") continue;
    const own = ctx.runners.get(ctx.runnerIdOfThread(t));
    const runner = own?.codex && own.host ? own : ctx.pickRunner();
    if (!runner?.host) continue;
    let s: PrStatus;
    try {
      s = await runner.host.prStatus(pr.url);
    } catch {
      continue; // gh missing or signed out, or a PC from before PR watching: try again next round.
    }
    if (t.pr !== pr) continue;
    // Reviews and comments from before the watch began are not news; a check already failing is.
    const first = pr.checkedAt === undefined;
    const seen = new Set(pr.seen);
    const events: string[] = [];
    for (const c of s.checks) {
      if (!c.done || !c.failed || seen.has(c.key)) continue;
      seen.add(c.key);
      events.push(`CI check "${c.name}" failed.${c.url ? ` Details: ${c.url}` : ""}`);
    }
    for (const n of s.notes) {
      if (seen.has(n.key)) continue;
      seen.add(n.key);
      if (first || (!n.body.trim() && n.state !== "changes_requested")) continue;
      const body = n.body.length > 1500 ? `${n.body.slice(0, 1500)}…` : n.body;
      events.push(`${n.kind === "review" ? `Review (${n.state})` : "Comment"} by ${n.author}:\n${body}`);
    }
    pr.checkedAt = Date.now();
    pr.seen = [...seen].slice(-300);
    pr.failing = s.checks.filter((c) => c.done && c.failed).map((c) => c.name);
    if (s.state !== "open") {
      pr.state = s.state;
      ctx.addMessage(t.id, "system", s.state === "merged" ? "PR이 병합되었습니다. 지켜보기를 마칩니다." : "PR이 닫혔습니다. 지켜보기를 마칩니다.");
      if (s.state === "merged" && t.state !== "done") ctx.setState(t, "done");
    } else if (events.length) {
      ctx.addMessage(t.id, "system", `PR에 새 소식이 있어 스레드를 깨웠습니다: ${events.length === 1 ? events[0]!.split("\n")[0] : `${events.length}건`}`);
      void ctx.deliver(t, `<pr-event url="${pr.url}">\n${events.map((e) => `- ${e}`).join("\n")}\n</pr-event>`);
    }
    ctx.touchThread(t);
  }
}
