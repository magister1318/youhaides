import { loopbackUrl, type CodexUpdateCheck, type Host } from "../host.ts";
import { checkMcpServer, mcpConfig, mcpStatus, mcpView } from "../mcp.ts";
import type { Memory } from "../memory.ts";
import { projectFolder } from "../threadMove.ts";
import type { Diagnostics, McpServer, McpServerView, McpStatus, PcDiagnostics, Thread, ThreadReview } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { errMsg, OfflineError, prUrlOf, Runner } from './shared.ts';
import { compareVersions } from '../versions.ts';

type Context = Pick<OrchestratorContext,
  | 'addMessage'
  | 'codexOf'
  | 'emitUi'
  | 'hostCall'
  | 'hostOf'
  | 'mcpServers'
  | 'memoryOf'
  | 'mustThread'
  | 'opts'
  | 'problems'
  | 'refreshCodexDefaults'
  | 'refreshModels'
  | 'reviewOn'
  | 'reviews'
  | 'runner'
  | 'runnerIdOfThread'
  | 'runnerOfThread'
  | 'runners'
  | 'setState'
  | 'settings'
  | 'store'
  | 'syncMcp'
  | 'syncMcpEverywhere'
  | 'watchPr'
>;

/** Diff, files and links of a thread. */
export async function review(ctx: Context, threadId: string): Promise<ThreadReview> {
  const thread = ctx.mustThread(threadId);
  const found = new Set<string>();
  history: for await (const page of ctx.store.historyPages(thread.id)) {
    for (const m of [...page].reverse()) if (m.author === "agent") {
      for (const link of (m.text.match(/https?:\/\/[^\s)<>\]"']+/g) ?? []).reverse()) {
        found.add(link);
        if (found.size >= 50) break history;
      }
    }
  }
  const links = [...found].reverse();
  try {
    return { threadId: thread.id, ...(await ctx.reviewOn(thread, ctx.hostOf(ctx.runnerOfThread(thread)))), links };
  } catch (err) {
    // The PC is off: show the copies the hub kept of the thread's output.
    const stored = ctx.opts.files?.list(`t/${thread.id}/`) ?? [];
    if (!(err instanceof OfflineError) || !stored.length) throw err;
    const url = (path: string) => `/thread-files/${thread.id}/${path.split("/").map(encodeURIComponent).join("/")}`;
    return { threadId: thread.id, diff: null, files: stored.sort((a, b) => b.mtime - a.mtime).map((f) => ({ ...f, url: url(f.path) })), links, stored: true };
  }
}

/** Git review updates intent-to-add entries; background and page reviews must take turns. */
export function reviewOn(ctx: Context, thread: Thread, host: Host): ReturnType<Host["review"]> {
  const previous = ctx.reviews.get(thread.id) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => host.review(thread));
  ctx.reviews.set(thread.id, next);
  return next.finally(() => {
    if (ctx.reviews.get(thread.id) === next) ctx.reviews.delete(thread.id);
  });
}

export async function mergeThread(ctx: Context, threadId: string): Promise<string> {
  const thread = ctx.mustThread(threadId);
  const project = ctx.store.project(thread.projectId)!;
  const host = ctx.hostOf(ctx.runnerOfThread(thread));
  const repo = projectFolder(project, ctx.runnerIdOfThread(thread)) ?? (project.repoUrl ? await host.syncRepo(project.id, project.repoUrl) : null);
  if (!repo) throw new Error("이 프로젝트에는 병합할 저장소가 없습니다.");
  const result = await host.merge(thread, repo, !project.repoPath);
  ctx.addMessage(thread.id, "system", result);
  ctx.addMessage(project.coordinatorThreadId, "system", `${thread.title}: ${result}`);
  ctx.setState(thread, "done");
  return result;
}

export async function createPullRequest(ctx: Context, threadId: string): Promise<string> {
  const thread = ctx.mustThread(threadId);
  const result = await ctx.hostOf(ctx.runnerOfThread(thread)).pullRequest(thread);
  ctx.addMessage(thread.id, "system", result);
  const url = prUrlOf(result);
  if (url) {
    ctx.watchPr(thread.id, url);
    ctx.addMessage(thread.id, "system", "이 PR의 CI 실패와 리뷰 댓글이 오면 스레드가 깨어나 고칩니다.");
  }
  return result;
}

// ───────────────────────────── MCP servers ─────────────────────────────
export function mcpServers(ctx: Context): McpServer[] {
  return ctx.settings.get<McpServer[]>("mcp.servers") ?? [];
}

/** Puts ADE's MCP servers into a PC's Codex config and takes out removed ones; running threads pick them up. */
export async function syncMcp(ctx: Context, r: Runner): Promise<void> {
  const codex = ctx.codexOf(r);
  const removed = ctx.settings.get<string[]>("mcp.removed") ?? [];
  if (!removed.length && !ctx.mcpServers().length) return;
  for (const name of removed) await codex.writeConfig(`mcp_servers.${name}`, null);
  for (const s of ctx.mcpServers()) await codex.writeConfig(`mcp_servers.${s.name}`, mcpConfig(s));
  await codex.reloadMcp();
}

export async function syncMcpEverywhere(ctx: Context): Promise<void> {
  const online = [...ctx.runners.values()].filter((r) => r.codex);
  const results = await Promise.allSettled(online.map((r) => ctx.syncMcp(r)));
  const failed = online.filter((_, i) => results[i]!.status === "rejected").map((r) => r.info.name);
  if (failed.length) ctx.emitUi({ type: "error", message: `${failed.join(", ")}의 Codex 설정에 MCP 서버를 반영하지 못했습니다.` });
}

/** ADE's MCP servers, without secrets, and every connected PC's view of all its servers. */
export async function mcpState(ctx: Context): Promise<{ servers: McpServerView[]; status: Record<string, McpStatus[] | { error: string }> }> {
  const managed = new Set(ctx.mcpServers().map((s) => s.name));
  const status: Record<string, McpStatus[] | { error: string }> = {};
  await Promise.all(
    [...ctx.runners.values()].filter((r) => r.codex).map(async (r) => {
      try {
        status[r.info.id] = (await ctx.codexOf(r).listMcpStatus()).map((s) => mcpStatus(s, managed));
      } catch (err) {
        status[r.info.id] = { error: errMsg(err) };
      }
    }),
  );
  return { servers: ctx.mcpServers().map(mcpView), status };
}

/** Adds or changes an MCP server on every PC. `keepSecrets` keeps the stored token and env of an edited one. */
export async function saveMcp(ctx: Context, input: McpServer, opts: { previousName?: string; keepSecrets?: boolean } = {}): Promise<void> {
  const list = ctx.mcpServers();
  const old = list.find((s) => s.name === (opts.previousName ?? input.name));
  const server = checkMcpServer(opts.keepSecrets && old ? { ...input, bearerToken: old.bearerToken, env: old.env } : input);
  if (server.name !== old?.name && list.some((s) => s.name === server.name)) throw new Error(`${server.name}이라는 MCP 서버가 이미 있습니다.`);
  const next = [...list.filter((s) => s !== old), server].sort((a, b) => a.name.localeCompare(b.name));
  const removed = (ctx.settings.get<string[]>("mcp.removed") ?? []).filter((n) => n !== server.name);
  if (old && old.name !== server.name) removed.push(old.name);
  ctx.settings.set("mcp.servers", next);
  ctx.settings.set("mcp.removed", removed);
  await ctx.syncMcpEverywhere();
}

export async function removeMcp(ctx: Context, name: string): Promise<void> {
  ctx.settings.set("mcp.servers", ctx.mcpServers().filter((s) => s.name !== name));
  ctx.settings.set("mcp.removed", [...new Set([...(ctx.settings.get<string[]>("mcp.removed") ?? []), name])]);
  await ctx.syncMcpEverywhere();
}

/** OAuth sign-in for an MCP server on one PC. Its page has to open in a browser on that PC. */
export async function mcpLogin(ctx: Context, runnerId: string, name: string): Promise<string> {
  return (await ctx.codexOf(ctx.runner(runnerId)).mcpLogin(name)).authorizationUrl;
}

/**
   * Finishes a sign-in done on another device: the page there ended at the PC's own
   * http://localhost address, which only the PC can open.
   */
export async function finishLogin(ctx: Context, runnerId: string, url: string): Promise<string> {
  loopbackUrl(url);
  const res = await ctx.hostCall(runnerId, (h) => h.openLoopback(url));
  if (res.status >= 400) throw new Error(`PC가 로그인을 마치지 못했습니다 (${res.status}). ${res.text}`.trim());
  return res.text;
}

/** The desktop app on that PC downloads the new version and restarts into it. */
  /** A PC's state, versions, log and recent trouble, for the diagnostics screen. */
export async function diagnostics(ctx: Context, runnerId: string): Promise<Diagnostics> {
  const r = ctx.runner(runnerId);
  const mine = ctx.store.threads.filter((t) => ctx.runnerIdOfThread(t) === runnerId);
  const titles = new Map(mine.map((t) => [t.id, t.title]));
  let pc: PcDiagnostics | null = null;
  let pcError: string | undefined;
  if (!r.host || !r.codex) pcError = "PC가 꺼져 있어 PC 쪽 정보는 없습니다.";
  else {
    try {
      pc = await r.host.diagnostics();
    } catch (err) {
      pcError = /unknown|not found|method/i.test(errMsg(err)) ? "이 PC의 ADE가 예전 버전이라 PC 쪽 정보를 주지 않습니다. 업데이트하세요." : errMsg(err);
    }
  }
  return {
    at: Date.now(),
    runner: r.info,
    pc,
    ...(pcError ? { pcError } : {}),
    ...(ctx.opts.hubStatus ? { hub: ctx.opts.hubStatus() } : {}),
    problems: ctx.problems.filter((p) => titles.has(p.threadId)).slice(-50).reverse().map((p) => ({ ...p, title: titles.get(p.threadId)! })),
    threads: { total: mine.length, working: mine.filter((t) => t.activeTurnId).length },
  };
}

/**
 * "Refresh models" on a PC: asks it to look for a newer Codex CLI (which it installs in the
 * background and switches to when idle, coming back with its models), and reads the models
 * its current Codex offers now. Returns what to tell the person.
 */
export async function refreshCodex(ctx: Context, runnerId: string): Promise<string> {
  let check: CodexUpdateCheck | null = null;
  let failure: string | null = null;
  try {
    check = await ctx.hostCall(runnerId, (h) => h.updateCodex());
  } catch (err: any) {
    failure = String(err?.message ?? err);
  }
  const models = await ctx.refreshModels(runnerId);
  await ctx.refreshCodexDefaults(runnerId).catch(() => {});
  const count = `모델 ${models.length}개`;
  if (check && (!check.running || compareVersions(check.latest, check.running) > 0)) {
    return `Codex ${check.latest}을(를) 내려받는 중입니다. 진행 중인 작업이 없을 때 바꾸고, 그때 새 모델 목록을 받습니다. (지금 ${count})`;
  }
  if (check) return `Codex ${check.running}이(가) 최신입니다. 모델 목록을 새로 받았습니다. (${count})`;
  // Runners from before desktop 0.1.17 pass the call on to Codex, which does not know it.
  const old = /updateCodex|method not found|unknown variant/i.test(failure ?? "");
  return old
    ? `모델 목록을 새로 받았습니다 (${count}). 이 PC의 ADE 앱을 업데이트하면 Codex도 자동으로 최신이 됩니다.`
    : `모델 목록을 새로 받았습니다 (${count}). Codex 업데이트는 확인하지 못했습니다: ${failure}`;
}

export function updateApp(ctx: Context, runnerId: string): Promise<void> {
  return ctx.hostCall(runnerId, (h) => h.updateApp());
}

export async function hostCall<T>(ctx: Context, runnerId: string, fn: (h: Host) => Promise<T>): Promise<T> {
  const r = ctx.runner(runnerId);
  try {
    return await fn(ctx.hostOf(r));
  } catch (err) {
    if (/unknown host call|writeUpload|method not found|unknown variant/i.test(errMsg(err))) throw new Error(`${r.info.name}의 ADE가 예전 버전입니다. 그 PC에서 ADE를 업데이트한 뒤 다시 해 보세요.`);
    throw err;
  }
}

export function memoryFiles(ctx: Context, projectId: string): Array<{ name: string; content: string }> {
  const mem = ctx.memoryOf(projectId);
  return mem.list().map((f) => ({ name: f.name, content: mem.read(f.name) ?? "" }));
}

export function writeMemory(ctx: Context, projectId: string, name: string, content: string): void {
  ctx.memoryOf(projectId).write(name, content);
}

export function deleteMemory(ctx: Context, projectId: string, name: string): void {
  ctx.memoryOf(projectId).delete(name);
}

export function memoryOf(ctx: Context, projectId: string): Memory {
  return ctx.opts.memory(projectId);
}
