import { textInput } from "../codex/protocol.ts";
import { RpcRequestError } from "../codex/rpc.ts";
import { COORDINATOR_CONFIG, COORDINATOR_OUTPUT_SCHEMA } from "../policy.ts";
import { COORDINATOR_PROMPT_VERSION, coordinatorInstructions, workerInstructions, wrapMessage } from "../prompts.ts";
import { projectFolder } from "../threadMove.ts";
import { toolsFor } from "../tools.ts";
import type { Message, PendingInput, Project, Thread, Upload } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { codexTrouble, COORDINATOR_EFFORT, errMsg, hashText, id, imagesOf, OfflineError, Runner, withAttachments } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'acceptInput'
  | 'addMessage'
  | 'arrived'
  | 'bringUploads'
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
  | 'movable'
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
  | 'syncShared'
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
  if (!input || locked(input)) throw new Error("이미 PC에 전달한 지시는 바꿀 수 없습니다. 목록을 새로 불러왔습니다.");
  if (!["edit", "delete", "up", "down"].includes(action)) throw new Error("알 수 없는 변경입니다.");
  if (action === "edit") {
    if (typeof text !== "string" || !text.trim() || text.length > 20_000) throw new Error("지시는 1~20,000자로 적어 주세요.");
    const message = input.messageId ? ctx.store.message(input.messageId) : undefined;
    input.userText = text;
    if (message && (message.author === "user" || message.author === "coordinator")) {
      input.text = wrapMessage(message.author, withAttachments(text, message.attachments ?? []));
      ctx.updateMessage(message, { text });
    } else {
      // Legacy queues keep their protocol wrapper and attachment paths when edited.
      const wrapped = /^(<message\b[^>]*>\n)([\s\S]*)(\n<\/message>)$/.exec(input.text);
      const attachments = /\n\n<attachments>[\s\S]*<\/attachments>$/.exec(wrapped?.[2] ?? input.text)?.[0] ?? "";
      input.text = wrapped ? `${wrapped[1]}${text}${attachments}${wrapped[3]}` : `${text}${attachments}`;
    }
  } else if (action === "delete") {
    list.splice(at, 1);
    const message = input.messageId ? ctx.store.message(input.messageId) : undefined;
    if (message) ctx.updateMessage(message, { cancelled: true });
  }
  else {
    const to = at + (action === "up" ? -1 : 1);
    if (!list[to]) return;
    if (locked(list[to]!)) throw new Error("전달 중인 지시 앞으로 옮길 수 없습니다.");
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
export async function sendUserMessage(ctx: Context, threadId: string, text: string, uploads: Upload[] = [], clientId?: string): Promise<void> {
  const thread = ctx.mustThread(threadId);
  // The page sends a message again when it is unsure the first one arrived.
  if (ctx.arrived(thread.id, clientId)) return;
  if (thread.interrupted) delete thread.interrupted;
  const attachments = await ctx.taking(clientId, () => ctx.saveUploads(thread, uploads));
  const message = ctx.addMessage(thread.id, "user", text, { ...(attachments.length ? { attachments } : {}), ...(clientId ? { clientId } : {}) });
  if (thread.kind === "coordinator") ctx.undelegated.set(thread.id, withAttachments(text, attachments));
  const body = wrapMessage("user", withAttachments(text, attachments));
  return ctx.deliver(thread, body, imagesOf(attachments), { id: id("input"), text: body, images: imagesOf(attachments), userText: text, messageId: message.id, attachmentCount: attachments.length, waitForTurn: true });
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
  const body = project.instructions.trim() || "(지침이 지워졌습니다. 이전 지침은 더 따르지 않습니다.)";
  return `<project-instructions updated="true">\nThe person changed the project instructions. From now on follow these instead of the earlier ones:\n${body}\n</project-instructions>\n${text}`;
}

/**
   * Persist input before delivery. User instructions wait for a running turn;
   * coordinator and system instructions retain their existing steering behavior.
   */
export function deliver(ctx: Context, thread: Thread, text: string, images: string[] = [], input: PendingInput = { text, images }): Promise<void> {
  input.id ??= id("input");
  thread.archived = undefined;
  (thread.pendingInputs ??= []).push(input);
  if (!thread.activeTurnId && thread.state !== "working") { thread.state = "working"; thread.stateSince = Date.now(); }
  ctx.touchThread(thread);
  // A page may disconnect immediately after sending; the delivery must already be durable.
  ctx.store.flush();
  if (!ctx.runnerFor(thread)) {
    const r = ctx.runners.get(ctx.runnerIdOfThread(thread));
    ctx.addMessage(thread.id, "system", r && !ctx.movable(thread) ? `${r.info.name}이(가) 연결되어 있지 않아 다시 연결되면 전달합니다.` : "켜져 있는 PC가 없어 PC가 연결되면 이어서 합니다.");
    return Promise.resolve();
  }
  return ctx.drain(thread);
}

/** Runs only while a PC is available. Inputs stay queued until start/steer answers. */
export function drain(ctx: Context, thread: Thread): Promise<void> {
  if (thread.pendingMove) return Promise.resolve();
  const active = ctx.queues.get(thread.id);
  if (active) return active as Promise<void>;
  if (!ctx.runnerFor(thread)) return Promise.resolve();
  let reconnect = false;
  let waitingForTurn = false;
  const next = ctx.track(Promise.resolve().then(async () => {
    while (ctx.store.thread(thread.id) === thread && thread.pendingInputs?.length) {
      if (thread.pendingMove && !thread.activeTurnId) break;
      const runner = ctx.runnerFor(thread);
      if (!runner) break;
      const input = thread.pendingInputs[0]!;
      if (thread.activeTurnId && input.waitForTurn && !input.delivery) { waitingForTurn = true; break; }
      if (thread.kind === "coordinator") {
        const said = /^<message from="user">\n([\s\S]*)\n<\/message>$/.exec(input.text)?.[1];
        if (said) ctx.undelegated.set(thread.id, said);
        else ctx.undelegated.delete(thread.id);
      }
      const connection = runner.connection;
      thread.pendingInput = input;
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
        if (!runner.codex || err instanceof OfflineError) break;
        delete thread.pendingInput;
        ctx.addMessage(thread.id, "system", `메시지를 전하지 못했습니다: ${codexTrouble(errMsg(err))}`);
        ctx.setState(thread, "failed");
      }
      ctx.acceptInput(thread, input);
    }
  }).finally(() => {
    ctx.queues.delete(thread.id);
    if ((reconnect || (waitingForTurn && !thread.activeTurnId)) && thread.pendingInputs?.length && ctx.runnerFor(thread)) void ctx.drain(thread);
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
  let { text, images } = input;
  ({ text, images } = await ctx.bringUploads(thread, runner, text, images));
  const codex = ctx.codexOf(runner);
  const project = ctx.store.project(thread.projectId);
  const shared = project ? await ctx.syncShared(project, runner) : null;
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
    // The coordinator only routes work; the PC's default (often xhigh) made it take ten seconds and more.
    effort: thread.effort ?? ctx.projectDefault(thread).effort ?? (thread.kind === "coordinator" ? COORDINATOR_EFFORT : null),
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
  // MCP servers turned off for the project. Only ADE's own: naming one the PC lacks breaks Codex's config.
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
  let restored = thread.handover ?? (typeof context === "string" ? context : await context);
  if (thread.handover) restored = (await ctx.bringUploads(thread, runner, restored, [])).text;
  const developerInstructions = coordinator
    ? coordinatorInstructions(project, memory, thread.cwd, restored, shared)
    : workerInstructions(project, thread, memory, shared, restored);
  const { threadId } = await codex.startThread({
    cwd: thread.cwd,
    model: ctx.opts.model ?? null,
    sandbox,
    approvalPolicy: "on-request",
    // The PC's Codex config may send approvals to its auto reviewer, which denies MCP calls
    // ("user rejected MCP tool call") without ADE ever seeing them.
    approvalsReviewer: "user",
    developerInstructions,
    serviceName: "ade",
    config,
    dynamicTools: toolsFor(thread.kind),
  });
  thread.codexThreadId = threadId;
  delete thread.handover;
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
  const folder = projectFolder(project, runner.info.id);
  let repo: string | null = thread.code !== false ? folder ?? null : null;
  if (project.repoUrl && (thread.kind === "coordinator" || thread.code !== false)) {
    try {
      repo = await host.syncRepo(project.id, project.repoUrl);
    } catch (err) {
      if (!runner.host || err instanceof OfflineError) throw err;
      ctx.addMessage(thread.id, "system", `${runner.info.name}에서 저장소를 받지 못했습니다 (${errMsg(err)}). 저장소 없이 진행합니다.`);
    }
  }
  if (thread.kind === "worker" && repo) {
    try {
      thread.worktree = await host.createWorktree(repo, project.id, thread.id, thread.title);
      if (thread.worktree) thread.cwd = thread.worktree.path;
    } catch (err) {
      if (!runner.host || err instanceof OfflineError) throw err;
      if (!project.repoPath) throw err;
      ctx.addMessage(thread.id, "system", `작업 사본(worktree)을 만들지 못해 프로젝트 폴더에서 바로 작업합니다. 다른 스레드와 같은 파일을 고칠 수 있으니 병합 전에 변경 내용을 확인하세요. (${errMsg(err)})`);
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
