import { claudeModel, ENGINES } from "../engines.ts";
import { t as translate } from "../i18n.ts";
import { type DynamicToolCallParams, type DynamicToolCallResponse } from "../codex/protocol.ts";
import { wrapMessage } from "../prompts.ts";
import type { Author, Decision, ThreadState } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { errMsg, fail, id, isCloud, ok, prUrlOf } from './shared.ts';
import { deviceZone, preview, routineStatus, ScheduleError } from "../schedule.ts";

type Context = Pick<OrchestratorContext,
  | 'addMessage'
  | 'archiveThread'
  | 'closingThreads'
  | 'deliver'
  | 'emitUi'
  | 'imagesForRequest'
  | 'interrupt'
  | 'memoryOf'
  | 'mustThread'
  | 'outputsOf'
  | 'renameThread'
  | 'routineOp'
  | 'setState'
  | 'spawnWorker'
  | 'spawningTurns'
  | 'store'
  | 'threadRoot'
  | 'touchThread'
  | 'turnOutputs'
  | 'watchPr'
  | 'withPersonsWords'
>;

// ─────────────────────────────── tools ───────────────────────────────
export async function callTool(ctx: Context, call: DynamicToolCallParams): Promise<DynamicToolCallResponse> {
  const thread = ctx.store.threadByCodexId(call.threadId);
  if (!thread) return fail("unknown thread");
  const project = ctx.store.project(thread.projectId)!;
  const args = (call.arguments ?? {}) as Record<string, any>;
  // A missing argument must fail the call. `String(undefined)` once turned a report
  // without text into the visible message "undefined".
  const required = (name: string): string => {
    const value = args[name];
    if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required: a non-empty string`);
    return value;
  };
  const target = () => {
    const t = ctx.store.thread(String(args.threadId));
    if (!t || t.projectId !== project.id) throw new Error(`no thread ${args.threadId} in this project`);
    return t;
  };
  try {
    switch (call.tool) {
      case "spawn_thread": {
        // Claude Code takes its own names; a wrong one is worth telling the person about, not a silent default.
        const model = typeof args.model !== "string" || !args.model.trim() ? null : project.engine === "claude" ? claudeModel(args.model) : args.model;
        if (model === undefined) throw new Error(`unknown model "${args.model}". Use one of: ${ENGINES.claude.models.map((m) => m.id).join(", ")}`);
        ctx.spawningTurns.add(call.turnId);
        const t = await ctx.spawnWorker(project, required("title"), ctx.withPersonsWords(thread, required("task")), thread, {
          from: "coordinator",
          code: args.kind !== "research",
          model,
          effort: typeof args.effort === "string" ? args.effort : null,
          images: ctx.imagesForRequest(thread),
        });
        return ok(`Started thread ${t.id} "${t.title}"${t.worktree ? ` on branch ${t.worktree.branch}` : ""}.`);
      }
      case "message_thread": {
        const t = target();
        const text = thread.kind === "coordinator" ? ctx.withPersonsWords(thread, required("text")) : required("text");
        const author: Author = thread.kind === "coordinator" ? "coordinator" : "thread";
        ctx.addMessage(t.id, author, text, { fromThreadId: thread.id });
        const wrapped = thread.kind === "coordinator" ? wrapMessage("coordinator", text) : wrapMessage("thread", text, thread);
        void ctx.deliver(t, wrapped, thread.kind === "coordinator" ? ctx.imagesForRequest(thread) : []);
        return ok(t.activeTurnId ? `Delivered to ${t.id} mid-turn.` : `Delivered to ${t.id}.`);
      }
      case "list_threads":
        return ok(
          JSON.stringify(
            ctx.store.threadsOf(project.id).filter((t) => t.kind === "worker").map((t) => ({
              id: t.id, title: t.title, state: t.state, branch: t.worktree?.branch ?? null,
              checklist: t.checklist, updatedAt: new Date(t.updatedAt).toISOString(),
            })),
            null, 1,
          ),
        );
      case "read_thread": {
        const t = target();
        const limit = Math.min(Number(args.limit) || 20, 100);
        const msgs = ctx.store.page(t.id, limit, undefined, "text").messages;
        return ok(msgs.map((m) => `[${m.author}] ${m.text}`).join("\n\n") || "(no messages)");
      }
      case "interrupt_thread": {
        const t = target();
        await ctx.interrupt(t.id);
        return ok(`Interrupted ${t.id}.`);
      }
      case "update_checklist": {
        const next = normalizeSteps(args.text) ?? normalizeSteps(args.checklist);
        if (!next) return fail("No valid steps. Send a list with ✓, ✱ or ○. Previous checklist retained.");
        delete thread.checklistSource;
        if(thread.checklist !== next) thread.checklistUpdatedAt = Date.now();
        thread.checklist = next;
        ctx.touchThread(thread);
        return ok("Checklist updated.");
      }
      case "start_new_thread": {
        if (thread.kind !== "worker") return fail("only threads can use start_new_thread; use spawn_thread");
        const coord = ctx.mustThread(project.coordinatorThreadId);
        const request = ctx.store.page(thread.id, 1, undefined, "user").messages[0];
        const code = args.kind ? args.kind !== "research" : isCloud(project) ? !!thread.code : !!thread.worktree;
        const task = [
          required("task"),
          translate("tools.continuing_work_from_thread_use_read_thread", { title: thread.title, id: thread.id }),
          request ? translate("tools.request_from_that_thread", { value: request.text.split("\n").join("\n> ") }) : "",
        ].filter(Boolean).join("\n\n");
        const t = await ctx.spawnWorker(project, required("title"), task, coord, {
          from: "coordinator",
          via: thread,
          code,
          model: thread.model ?? null,
          effort: thread.effort ?? null,
        });
        // A card in this thread opens the new one.
        ctx.addMessage(thread.id, "system", t.title, { threadRef: t.id });
        const close = args.closeThisThread === true;
        if (close) {
          ctx.setState(thread, "done");
          if (thread.activeTurnId) ctx.closingThreads.add(thread.id);
          else ctx.archiveThread(thread.id, true);
        }
        return ok(`Started thread ${t.id} "${t.title}"; it shows in the project chat and as a card in your thread.${close ? " Your thread is done and will be archived when this turn ends; reply in one sentence and stop." : ""}`);
      }
      case "set_state": {
        const state = String(args.state) as ThreadState;
        if (!["working", "blocked", "review", "done"].includes(state)) return fail("state must be working, blocked, review or done");
        ctx.setState(thread, state);
        return ok(`State is ${state}.`);
      }
      case "report_to_coordinator": {
        const coord = ctx.mustThread(project.coordinatorThreadId);
        const text = required("text");
        const { outputs, outside } = await ctx.outputsOf(thread, text, Array.isArray(args.files) ? args.files.map(String) : []);
        const current = ctx.turnOutputs.get(thread.id);
        if(current && outputs.length) {
          for (const o of outputs) current.files.add(o.path);
          thread.pendingFiles = {since:current.since,paths:[...current.files]};
          ctx.touchThread(thread);
        }
        ctx.addMessage(coord.id, "thread", text, { fromThreadId: thread.id, ...(outputs.length ? { outputs } : {}) });
        void ctx.deliver(coord, wrapMessage("thread", text, thread));
        const note = outside.length ? ` These are outside your folder ${ctx.threadRoot(thread.id)}, so the person cannot open them: ${outside.join(", ")}. Copy them into your folder and report again with their new paths.` : "";
        return ok(`Reported to the coordinator${outputs.length ? ` with ${outputs.length} file(s) the person can open` : ""}.${note}`);
      }
      case "attach_files": {
        const { outputs, outside } = await ctx.outputsOf(thread, "", Array.isArray(args.files) ? args.files.map(String) : []);
        const current = ctx.turnOutputs.get(thread.id);
        if(current && outputs.length) {
          for (const o of outputs) current.files.add(o.path);
          thread.pendingFiles = {since:current.since,paths:[...current.files]};
          ctx.touchThread(thread);
        }
        const note = outside.length ? ` Not attached, outside your folder ${ctx.threadRoot(thread.id)}: ${outside.join(", ")}. Copy them into your folder and attach again.` : "";
        return ok(`${outputs.length} file(s) will be attached to your reply as cards.${note}`);
      }
      case "request_decision": {
        const raw = (Array.isArray(args.options) ? args.options : []).slice(0, 4);
        const options = raw.map((o: any) => String(typeof o === "object" && o ? (o.label ?? "") : o));
        const consequences = raw.map((o: any) => (typeof o === "object" && o && o.consequence ? String(o.consequence) : null));
        if (options.length < 2 || options.some((o: string) => !o.trim())) return fail("give 2-4 options, each with a label");
        const d: Decision = {
          id: id("dec"),
          threadId: thread.id,
          question: required("question"),
          options,
          ...(consequences.some(Boolean) ? { consequences } : {}),
          ...(args.context ? { context: String(args.context) } : {}),
          ...(args.reason ? { reason: String(args.reason) } : {}),
          recommended: Number.isInteger(args.recommended) ? args.recommended : null,
          chosen: null,
          createdAt: Date.now(),
        };
        ctx.store.addDecision(d);
        ctx.emitUi({ type: "decision", decision: d });
        return ok(`Decision card ${d.id} posted. The person's choice will arrive as a <decision> message; keep working on the recommended option meanwhile unless it is irreversible. If they answer in words instead, or the question stops mattering, call close_decision.`);
      }
      case "close_decision": {
        const d = ctx.store.decision(String(args.decisionId));
        if (!d || ctx.store.thread(d.threadId)?.projectId !== project.id) return fail(`no decision ${args.decisionId} in this project`);
        if (d.chosen !== null || d.answer) return ok(`The person already answered: ${d.answer ?? d.options[d.chosen!]}.`);
        if (Number.isInteger(args.chose) && d.options[args.chose] !== undefined) d.chosen = args.chose;
        else d.withdrawn = true;
        ctx.store.touch();
        ctx.emitUi({ type: "decision", decision: d });
        return ok(d.withdrawn ? "Card withdrawn." : `Card closed with "${d.options[d.chosen!]}".`);
      }
      case "rename_thread": {
        const t = args.threadId ? target() : thread;
        if (t.kind !== "worker") return fail("only threads can be renamed");
        ctx.renameThread(t.id, required("title"));
        return ok(`Renamed to "${t.title}".`);
      }
      case "wake_me_later": {
        const minutes = Number(args.minutes);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 7 * 24 * 60) return fail("minutes must be between 1 and 10080 (a week)");
        thread.wake = { at: Date.now() + Math.round(minutes * 60_000), note: String(args.note ?? "").slice(0, 1000) };
        ctx.touchThread(thread);
        return ok(`You will be woken at ${new Date(thread.wake.at).toISOString()} with your note. Calling again replaces this wakeup. End your turn now; do not wait in a loop.`);
      }
      case "watch_pr": {
        const url = prUrlOf(String(args.url ?? ""));
        if (!url) return fail("give the pull request's https://github.com/<owner>/<repo>/pull/<number> address");
        ctx.watchPr(thread.id, url);
        return ok(`Watching ${url}. New CI failures and review comments will wake you as a <pr-event> message; fix them and push. When it is merged or closed the watch ends.`);
      }
      case "create_routine": {
        const calendar = args.calendar && typeof args.calendar === "object" ? { ...args.calendar, zone: args.calendar.zone || deviceZone() } : undefined;
        const first = Date.parse(String(args.firstRun ?? ""));
        const hours = Number(args.everyHours);
        if (!calendar && !Number.isFinite(first)) return fail(`Give calendar, or everyHours with firstRun as an ISO 8601 time with the person's UTC offset, e.g. 2026-10-30T09:00:00+09:00. It is now ${new Date().toISOString()}.`);
        const r = ctx.routineOp(project.id, { op: "add", routine: { title: String(args.title ?? ""), task: String(args.task ?? ""), code: args.kind === "code", ...(calendar ? { calendar } : { everyMinutes: Math.round(hours * 60), startAt: first }) } }, "agent")!;
        const when = r.calendar ? `on the rule ${JSON.stringify(r.calendar)}` : `every ${r.everyMinutes / 60} hour(s)`;
        return ok(`Routine ${r.id} "${r.title}" starts a new thread ${when}; next runs ${preview(r).map((t) => new Date(t).toISOString()).join(", ")}. The person can pause or change it in the schedule screen.`);
      }
      case "list_routines": {
        const now = Date.now();
        return ok(JSON.stringify((project.routines ?? []).map((r) => {
          const last = r.lastThreadId ? ctx.store.thread(r.lastThreadId) : undefined;
          return {
            id: r.id, title: r.title, task: r.task, revision: r.revision ?? 0,
            ...(r.calendar ? { calendar: r.calendar } : { everyHours: r.everyMinutes / 60 }),
            status: routineStatus(r, last?.routineRun ?? r.removedRuns?.[0], last, now),
            nextRun: r.ended ? null : new Date(r.nextAt).toISOString(), paused: !!r.paused, ended: !!r.ended,
            lastRun: r.lastRunAt ? new Date(r.lastRunAt).toISOString() : null,
          };
        }), null, 1) + `\nNow: ${new Date(now).toISOString()}`);
      }
      case "delete_routine": {
        ctx.routineOp(project.id, { op: "delete", id: String(args.routineId) }, "agent");
        return ok("Routine deleted.");
      }
      case "memory_read": {
        const mem = ctx.memoryOf(project.id);
        if (!args.name) return ok(mem.index());
        return ok(mem.read(String(args.name)) ?? `No memory named ${args.name}.`);
      }
      case "memory_write":
        ctx.memoryOf(project.id).write(required("name"), required("content"));
        return ok(`Saved ${args.name}.`);
      case "memory_delete":
        ctx.memoryOf(project.id).delete(String(args.name));
        return ok(`Deleted ${args.name}.`);
      default:
        return fail(`unknown tool ${call.tool}`);
    }
  } catch (err) {
    // Schedule refusals carry a code the agent can act on (see ScheduleErrorCode).
    return fail(err instanceof ScheduleError ? `Refused (${err.code}): ${err.message}` : errMsg(err));
  }
}

// Keep malformed tool calls from erasing a worker's last valid progress.
function normalizeSteps(input: unknown): string | undefined {
  if (typeof input !== "string") return;
  const lines = input.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const steps: string[] = [];
  let header = "";
  for (const line of lines) {
    const item = line.replace(/^(?:[-*•]|\d+[.)])\s+/, "");
    const step = /^(✓|✔|✱|▶|○|\[[xX ~-]\])\s*(\S.*)$/.exec(item);
    if (step) {
      const mark = /[✓✔xX]/.test(step[1]!) ? "✓" : /[✱▶~-]/.test(step[1]!) ? "✱" : "○";
      steps.push(mark + " " + step[2]);
    } else if (item !== line && !/^[✓✔✱▶○\[]/.test(item)) {
      steps.push("○ " + item);
    } else if (!header && !steps.length && !/^[✓✔✱▶○\[]/.test(item)) {
      header = line.replace(/^#{1,6}\s+/, "");
    }
  }
  return steps.length ? [header, ...steps].filter(Boolean).join("\n") : undefined;
}
