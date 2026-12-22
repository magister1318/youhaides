import { sessionEngine, localEngine } from "./shared.ts";
import { agyError } from "../acp/local.ts";
import { languageNames } from "../preferences.ts";
import { getLocale, t as translate } from "../i18n.ts";
import { textInput } from "../codex/protocol.ts";
import { RpcRequestError } from "../codex/rpc.ts";
import { COORDINATOR_CONFIG, COORDINATOR_OUTPUT_SCHEMA } from "../policy.ts";
import { disarmTags } from "../messageTags.ts";
import { COORDINATOR_PROMPT_VERSION, coordinatorInstructions, personsText, workerInstructions, wrapMessage } from "../prompts.ts";
import { toolsFor } from "../tools.ts";
import type { Message, PendingInput, Project, Thread, Upload } from "../types.ts";
import { sharedPath } from "./files.ts";
import { firstRoutineInput, holdDelivery } from "./schedules.ts";
import { claudeChoice, ENGINES, engineOf, isLocalEngine } from '../engines.ts';
import { failThread } from './state.ts';
import type { OrchestratorContext } from './context.ts';
import { codexTrouble, errMsg, hashText, id, imagesOf, OfflineError, Runner, withAttachments } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'onNotification'
  | 'callTool'
  | 'approvals'
  | 'acceptInput'
  | 'addMessage'
  | 'arrived'
  | 'chatSoFar'
  | 'codexOf'
  | 'deliver'
  | 'deliverNow'
  | 'drain'
  | 'emitUi'
  | 'ensureCodexThread'
  | 'finishedTurns'
  | 'hostOf'
  | 'mcpServers'
  | 'memoryOf'
  | 'mustThread'
  | 'opts'
  | 'prepareThread'
  | 'projectDefault'
  | 'queues'
  | 'reconcileTurns'
  | 'runnerFor'
  | 'runnerIdOfThread'
  | 'runnerOfThread'
  | 'runners'
  | 'saveUploads'
  | 'setState'
  | 'store'
  | 'taking'
  | 'touchThread'
  | 'track'
  | 'undelegated'
  | 'updateMessage'
  | 'withNewInstructions'
>;

export function updatePendingInput(ctx: Context, threadId: string, inputId: string, action: "edit" | "delete" | "up" | "down", text?: string): void {
  const thread = ctx.mustThread(threadId);
  const list = thread.pendingInputs ?? [];
  const at = list.findIndex((p) => p.id === inputId);
  const input = list[at];
  const locked = (p: PendingInput) => !!p.delivery || p === thread.pendingInput || (!!p.id && p.id === thread.pendingInput?.id);
  if (!input || locked(input)) throw new Error(translate("turns.instructions_already_sent_to_the_pc_cant"));
  if (!["edit", "delete", "up", "down"].includes(action)) throw new Error(translate("turns.unknown_change"));
  if (action === "edit") {
    if (typeof text !== "string" || !text.trim() || text.length > 20_000) throw new Error(translate("turns.use_1_20_000_characters_for_the"));
    const message = input.messageId ? ctx.store.message(input.messageId) : undefined;
    input.userText = text;
    if (message && (message.author === "user" || message.author === "coordinator")) {
      input.text = wrapMessage(message.author, withAttachments(text, message.attachments ?? []));
      ctx.updateMessage(message, { text });
    } else {
      // Legacy queues keep their protocol wrapper and attachment paths when edited.
      const wrapped = /^(<message\b[^>]*>\n)([\s\S]*)(\n<\/message>)$/.exec(input.text);
      const attachments = /\n\n<attachments>[\s\S]*<\/attachments>$/.exec(wrapped?.[2] ?? input.text)?.[0] ?? "";
      input.text = wrapped ? `${wrapped[1]}${disarmTags(text)}${attachments}${wrapped[3]}` : `${text}${attachments}`;
    }
  } else if (action === "delete") {
    list.splice(at, 1);
    const message = input.messageId ? ctx.store.message(input.messageId) : undefined;
    if (message) ctx.updateMessage(message, { cancelled: true });
  }
  else {
    const to = at + (action === "up" ? -1 : 1);
    if (!list[to]) return;
    if (locked(list[to]!)) throw new Error(translate("turns.this_cant_be_moved_ahead_of_an"));
    [list[at], list[to]] = [list[to]!, input];
  }
  if (!list.length) {
    delete thread.pendingInputs;
    if (!thread.activeTurnId && thread.state === "working") ctx.setState(thread, "idle");
  }
  ctx.touchThread(thread);
  ctx.store.flush();
}

/** The person writes in a thread (project chat = the coordinator thread). */
export async function sendUserMessage(ctx: Context, threadId: string, text: string, uploads: Upload[] = [], clientId?: string, steer = false): Promise<void> {
  const thread = ctx.mustThread(threadId);
  // The page sends a message again when it is unsure the first one arrived.
  if (ctx.arrived(thread.id, clientId)) return;
  if (thread.interrupted) delete thread.interrupted;
  const attachments = await ctx.taking(clientId, () => ctx.saveUploads(thread, uploads));
  const message = ctx.addMessage(thread.id, "user", text, { ...(attachments.length ? { attachments } : {}), ...(clientId ? { clientId } : {}) });
  if (thread.kind === "coordinator") ctx.undelegated.set(thread.id, withAttachments(text, attachments));
  const body = wrapMessage("user", withAttachments(text, attachments));
  return ctx.deliver(thread, body, imagesOf(attachments), { id: id("input"), text: body, images: imagesOf(attachments), userText: text, messageId: message.id, attachmentCount: attachments.length, waitForTurn: !steer });
}

/** Added to a worker's instruction when it is sent again: part of the work may already be there. */
const RETRY_NOTE = "\n<retry>\nThe last attempt at this instruction failed before it finished. Check what is already done, then finish the rest.\n</retry>";

/** "Try again" on a failed thread: sends the instruction that failed once more. */
export async function retryThread(ctx: Context, threadId: string): Promise<void> {
  const thread = ctx.mustThread(threadId);
  const input = thread.failure?.input;
  if (thread.state !== "failed" || !input || thread.activeTurnId || thread.pendingInputs?.length) return;
  const text = thread.kind === "coordinator" || input.text.endsWith(RETRY_NOTE) ? input.text : input.text + RETRY_NOTE;
  ctx.addMessage(thread.id, "system", translate("turns.trying_again"));
  return ctx.deliver(thread, text, input.images, { ...input, id: id("input"), text, waitForTurn: true });
}

export function setThreadModel(ctx: Context, threadId: string, model: string | null, effort: string | null): void {
  const thread = ctx.mustThread(threadId);
  thread.model = model;
  thread.effort = effort;
  ctx.touchThread(thread);
}

export async function interrupt(ctx: Context, threadId: string): Promise<void> {
  const thread = ctx.mustThread(threadId);
  // Stop also cancels preparation/offline delivery, before any asynchronous RPC can finish.
  delete thread.pendingInput;
  delete thread.pendingInputs;
  ctx.setState(thread, "idle");
  ctx.store.flush();
  if (thread.codexThreadId && thread.activeTurnId) {
    if (sessionEngine(thread.codexThreadId)) return localEngine(ctx.opts, thread.codexThreadId)?.cancel(thread);
    await ctx.codexOf(ctx.runnerOfThread(thread)).interruptTurn(thread.codexThreadId, thread.activeTurnId);
  }
}

// ───────────────────────────────── delivery ─────────────────────────────────

  /**
   * Project instructions are written into a thread's Codex context when it starts. When the
   * person changes them later, the thread's next message carries the new ones.
   */
export function withNewInstructions(ctx: Context, thread: Thread, text: string): string {
  const project = ctx.store.project(thread.projectId);
  if (!project) return text;
  const seen = hashText(project.instructions);
  if (thread.instructionsSeen === undefined) thread.instructionsSeen = seen;
  if (thread.instructionsSeen === seen) return text;
  thread.instructionsSeen = seen;
  ctx.store.touch();
  const body = project.instructions.trim() || translate("turns.the_instructions_were_removed_stop_following_them");
  return `<project-instructions updated="true">\nThe person changed the project instructions. From now on follow these instead of the earlier ones:\n${body}\n</project-instructions>\n${text}`;
}

/**
   * Persist input before delivery. User instructions wait for a running turn;
   * coordinator and system instructions retain their existing steering behavior.
   */
export function deliver(ctx: Context, thread: Thread, text: string, images: string[] = [], input: PendingInput = { text, images }): Promise<void> {
  input.id ??= id("input");
  thread.archived = undefined;
  delete thread.failure;
  (thread.pendingInputs ??= []).push(input);
  if (!thread.activeTurnId && thread.state !== "working") { thread.state = "working"; thread.stateSince = Date.now(); }
  ctx.touchThread(thread);
  // A page may disconnect immediately after sending; the delivery must already be durable.
  ctx.store.flush();
  if (!ctx.runnerFor(thread)) {
    const r = ctx.runners.get(ctx.runnerIdOfThread(thread));
    ctx.addMessage(thread.id, "system", r ? translate("turns.is_disconnected_the_instruction_will_be_sent", { name: r.info.name }) : translate("turns.no_pc_is_online_work_will_resume"));
    return Promise.resolve();
  }
  return ctx.drain(thread);
}

/** Runs only while a PC is available. Inputs stay queued until start/steer answers. */
export function drain(ctx: Context, thread: Thread): Promise<void> {
  const active = ctx.queues.get(thread.id);
  if (active) return active as Promise<void>;
  if (!ctx.runnerFor(thread)) return Promise.resolve();
  let reconnect = false;
  let waitingForTurn = false;
  const next = ctx.track(Promise.resolve().then(async () => {
    while (ctx.store.thread(thread.id) === thread && thread.pendingInputs?.length) {
      // A routine's first message with an unknown outcome waits for the person (resolveRoutineRun).
      if (thread.routineRun?.attention) break;
      const runner = ctx.runnerFor(thread);
      if (!runner) break;
      let input = thread.pendingInputs[0]!;
      if (thread.activeTurnId && input.waitForTurn && !input.delivery) {
        // A request to steer can pass queued work. An in-flight delivery stays at the front.
        const steerAt = thread.pendingInputs.findIndex((item) => item.waitForTurn === false);
        if (steerAt < 0) { waitingForTurn = true; break; }
        input = thread.pendingInputs.splice(steerAt, 1)[0]!;
        thread.pendingInputs.unshift(input);
      }
      if (thread.kind === "coordinator") {
        const said = personsText(input.text);
        if (said) ctx.undelegated.set(thread.id, said);
        else ctx.undelegated.delete(thread.id);
      }
      const connection = runner.connection;
      thread.pendingInput = input;
      const engine = engineOf(ctx.store.project(thread.projectId));
      const agy = isLocalEngine(engine);
      if (agy && input.delivery && firstRoutineInput(thread)) {
        holdDelivery(ctx, thread);
        break;
      }
      if (agy && input.delivery) {
        // No ACP turn history to verify an interrupted send. Never replay it automatically.
        ctx.acceptInput(thread, input);
        failThread(ctx, thread, translate(engine === "claude" ? "claude.failed" : "agy.closed"), input);
        continue;
      }
      if (input.delivery) {
        try {
          await ctx.reconcileTurns(runner, ctx.codexOf(runner));
        } catch {
          // Until the PC can prove whether it accepted this RPC, preserve the marker.
          break;
        }
      }
      if (thread.pendingInputs?.[0] !== input) continue;
      try {
        if (await ctx.deliverNow(thread, runner, input) === false) { waitingForTurn = true; break; }
      } catch (err) {
        // A dropped PC leaves the input queued for its next connection.
        if (runner.connection !== connection) {
          reconnect = true;
          break;
        }
        if ((!runner.codex && !agy) || err instanceof OfflineError) break;
        if (firstRoutineInput(thread)) {
          // The PC may have taken the run's first message before failing: never send it twice on our own.
          if (input.delivery && !(err instanceof RpcRequestError)) { holdDelivery(ctx, thread); break; }
          thread.routineRun!.failure = "delivery";
        }
        delete thread.pendingInput;
        failThread(ctx, thread, translate("turns.could_not_deliver_the_message", { value: engine === "claude" ? translate("claude.failed") : agy ? agyError(err) : codexTrouble(errMsg(err)) }), input);
      }
      ctx.acceptInput(thread, input);
    }
  }).finally(() => {
    ctx.queues.delete(thread.id);
    if ((reconnect || (waitingForTurn && (!thread.activeTurnId || thread.pendingInputs?.some((item) => item.waitForTurn === false))))
      && thread.pendingInputs?.length && ctx.runnerFor(thread)) void ctx.drain(thread);
  }), thread.id);
  ctx.queues.set(thread.id, next);
  return next;
}

export function acceptInput(ctx: Context, thread: Thread, input: PendingInput): void {
  if (thread.pendingInputs?.[0] !== input) return;
  thread.pendingInputs.shift();
  if (!thread.pendingInputs.length) delete thread.pendingInputs;
  delete input.delivery;
  ctx.store.touch();
  ctx.store.flush();
  ctx.emitUi({ type: "thread", thread });
}

export async function deliverNow(ctx: Context, thread: Thread, runner: Runner, input: PendingInput): Promise<void | false> {
  let { text } = input;
  const { images } = input;
  const project = ctx.store.project(thread.projectId);
  const shared = project ? await sharedPath(project, runner) : null;
  const engine = engineOf(project);
  if (project && isLocalEngine(engine)) {
    const agy = ctx.opts[engine];
    if (!agy) throw new Error(translate("agy.missing"));
    if (!thread.cwd) await ctx.prepareThread(thread, project, runner);
    const memory = ctx.memoryOf(project.id).index();
    const language = languageNames[getLocale()];
    const restored = !thread.codexThreadId ? await ctx.chatSoFar(thread) : "";
    const instructions = thread.kind === "coordinator"
      ? coordinatorInstructions(project, memory, thread.cwd, restored, shared, language)
        + "\nOnly use youhaness_coordinator tools. Never run shell commands or edit files. Final JSON format: " + JSON.stringify(COORDINATOR_OUTPUT_SCHEMA)
        + (engine === "claude" ? "\nModels for spawn_thread, only if the person asked for one: " + ENGINES.claude.models.map((m) => `${m.id} (${m.displayName})`).join(", ") : "")
      : workerInstructions(project, thread, memory, shared, restored, language);
    await agy.ensure(ctx, thread, runner.info.id, instructions);
    if (thread.pendingInputs?.[0] !== input) return;
    if (thread.activeTurnId && input.waitForTurn) return false;
    input.delivery = { kind: thread.activeTurnId ? "steer" : "start", afterTurnId: thread.activeTurnId, userMessageIds: [] };
    ctx.store.touch();
    ctx.store.flush();
    agy.prompt(thread, ctx.withNewInstructions(thread, text), images, engine === "claude" ? claudeChoice(thread.kind, thread, ctx.projectDefault(thread)) : undefined);
    return;
  }
  const codex = ctx.codexOf(runner);
  const codexThreadId = await ctx.ensureCodexThread(thread, runner, shared);
  text = ctx.withNewInstructions(thread, text);
  // Only the latest turn matters here; a thread that never ran a turn has none.
  const turns = await codex.readTurns(codexThreadId, null, 1);
  if (thread.pendingInputs?.[0] !== input) return;
  const last = turns.at(-1);
  if (!thread.activeTurnId && last?.status === "inProgress") thread.activeTurnId = last.id;
  if (thread.activeTurnId && input.waitForTurn && !input.delivery) {
    delete thread.pendingInput;
    ctx.touchThread(thread);
    return false;
  }
  input.delivery = { kind: thread.activeTurnId ? "steer" : "start", afterTurnId: thread.activeTurnId ?? last?.id ?? null, userMessageIds: last?.items?.filter((it) => it.type === "userMessage").map((it) => it.id) ?? [] };
  ctx.store.touch();
  ctx.store.flush();
  if (thread.activeTurnId) {
    try {
      await codex.steerTurn({ threadId: codexThreadId, input: textInput(text, images), expectedTurnId: thread.activeTurnId });
      return;
    } catch (err) {
      // The turn ended between our check and the steer; fall through to a new turn.
      if (!(err instanceof RpcRequestError)) throw err;
      thread.activeTurnId = null;
      input.delivery = { kind: "start", afterTurnId: last?.id ?? null, userMessageIds: [] };
      ctx.store.touch();
      ctx.store.flush();
    }
  }
  const turn = await codex.startTurn({
    threadId: codexThreadId,
    input: textInput(text, images),
    model: thread.model ?? ctx.projectDefault(thread).model ?? ctx.opts.model ?? null,
    effort: thread.effort ?? ctx.projectDefault(thread).effort ?? ENGINES.codex.defaults[thread.kind].effort,
    approvalsReviewer: "user",
    outputSchema: thread.kind === "coordinator" ? COORDINATOR_OUTPUT_SCHEMA : undefined,
  });
  // turn/started may have come first, and an approval after it may have blocked the thread.
  if (turn.status === "inProgress" && !ctx.finishedTurns.has(turn.id) && thread.activeTurnId !== turn.id) {
    thread.activeTurnId = turn.id;
    thread.stateSince = Date.now();
    ctx.setState(thread, "working");
  } else if (turn.status !== "inProgress" && !thread.activeTurnId) {
    delete thread.pendingInput;
    ctx.setState(thread, turn.status === "failed" ? "failed" : "idle");
  }
}

export async function ensureCodexThread(ctx: Context, thread: Thread, runner: Runner, shared: string | null = null): Promise<string> {
  await runner.ready;
  const codex = ctx.codexOf(runner);
  const project = ctx.store.project(thread.projectId)!;
  const coordinator = thread.kind === "coordinator";
  const sandbox = coordinator ? "read-only" : "workspace-write";
  // Threads may write in the project's shared folder as well as their own.
  // MCP servers turned off for the project. Only Youhaness's own: naming one the PC lacks breaks Codex's config.
  const known = new Set(ctx.mcpServers().map((s) => s.name));
  const off = Object.fromEntries((project.mcpOff ?? []).filter((n) => known.has(n)).map((n) => [`mcp_servers.${n}.enabled`, false]));
  const base = coordinator ? COORDINATOR_CONFIG : shared ? { "sandbox_workspace_write.writable_roots": [shared] } : null;
  const config = Object.keys(off).length ? { ...base, ...off } : base;

  if (coordinator && thread.codexThreadId && thread.promptVersion !== COORDINATOR_PROMPT_VERSION) {
    // Rules changed since this coordinator started; give it a fresh context (see prompts.ts).
    runner.loaded.delete(thread.codexThreadId);
    thread.codexThreadId = null;
  }
  if (thread.codexThreadId) {
    if (!runner.loaded.has(thread.codexThreadId)) {
      await codex.resumeThread({ threadId: thread.codexThreadId, cwd: thread.cwd, sandbox, approvalPolicy: "on-request", approvalsReviewer: "user", config });
      runner.loaded.add(thread.codexThreadId);
    }
    return thread.codexThreadId;
  }
  if (!thread.cwd) await ctx.prepareThread(thread, project, runner);
  const memory = ctx.memoryOf(project.id).index();
  const context = coordinator || thread.forkOf ? ctx.chatSoFar(thread) : "";
  let restored = typeof context === "string" ? context : await context;
  const developerInstructions = coordinator
    ? coordinatorInstructions(project, memory, thread.cwd, restored, shared, languageNames[getLocale()])
    : workerInstructions(project, thread, memory, shared, restored, languageNames[getLocale()]);
  const { threadId } = await codex.startThread({
    cwd: thread.cwd,
    model: ctx.opts.model ?? null,
    sandbox,
    approvalPolicy: "on-request",
    // The PC's Codex config may send approvals to its auto reviewer, which denies MCP calls
    // ("user rejected MCP tool call") without Youhaness ever seeing them.
    approvalsReviewer: "user",
    developerInstructions,
    serviceName: "youhaness",
    config,
    dynamicTools: toolsFor(thread.kind),
  });
  thread.codexThreadId = threadId;
  if (coordinator) thread.promptVersion = COORDINATOR_PROMPT_VERSION;
  thread.instructionsSeen = hashText(project.instructions);
  runner.loaded.add(threadId);
  ctx.store.touch();
  return threadId;
}

/**
   * A thread's folder on the PC that runs it: the project's repository (the coordinator
   * reads it; code threads get a worktree of it) or a folder of its own.
   */
export async function prepareThread(ctx: Context, thread: Thread, project: Project, runner: Runner): Promise<void> {
  const host = ctx.hostOf(runner);
  thread.runnerId = runner.info.id;
  const folder = project.repoPath;
  let repo: string | null = thread.code !== false ? folder ?? null : null;
  if (project.repoUrl && (thread.kind === "coordinator" || thread.code !== false)) {
    try {
      repo = await host.syncRepo(project.id, project.repoUrl);
    } catch (err) {
      if (!runner.host || err instanceof OfflineError) throw err;
      ctx.addMessage(thread.id, "system", translate("turns.could_not_clone_the_repository_on_continuing", { name: runner.info.name, value: errMsg(err) }));
    }
  }
  if (thread.kind === "worker" && repo) {
    try {
      thread.worktree = await host.createWorktree(repo, project.id, thread.id, thread.title);
      if (thread.worktree) thread.cwd = thread.worktree.path;
    } catch (err) {
      if (!runner.host || err instanceof OfflineError) throw err;
      if (!project.repoPath) throw err;
      ctx.addMessage(thread.id, "system", translate("turns.could_not_create_a_worktree_so_this", { value: errMsg(err) }));
    }
    if (!thread.cwd && folder) thread.cwd = folder;
  }
  if (thread.kind === "coordinator" && repo) thread.cwd = repo;
  if (!thread.cwd) thread.cwd = await host.threadFolder(project.id, thread.id);
  delete thread.code;
  if (ctx.store.thread(thread.id)) ctx.touchThread(thread);
}

/** The project chat so far, for a coordinator that starts over on another PC or with new rules. */
export function chatSoFar(ctx: Context, coord: Thread): string | Promise<string> {
  const read = (history: readonly Message[]) => {
    const msgs = history.filter((m) => m.text && !m.partial && !m.activity && !m.cancelled);
    // The currently delivered input and notes arrive as the turn itself.
    while (msgs.length && (msgs.at(-1)!.author === "user" || msgs.at(-1)!.author === "system")) msgs.pop();
    return msgs.slice(-40).map((m) => `[${m.author}] ${m.text.length > 600 ? `${m.text.slice(0, 600)}…` : m.text}`).join("\n\n");
  };
  if (!ctx.store.paged) return read(ctx.store.messagesOf(coord.id));
  return (async () => {
    const context: Message[] = [];
    history: for await (const page of ctx.store.historyPages(coord.id)) {
      for (const m of [...page].reverse()) {
        if (!m.text || m.partial || m.activity || m.cancelled) continue;
        if (!context.length && (m.author === "user" || m.author === "system")) continue;
        context.push(m);
        if (context.length >= 40) break history;
      }
    }
    return read(context.reverse());
  })();
}
