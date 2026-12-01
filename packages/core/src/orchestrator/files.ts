import type { ByteRange, FileData } from "../host.ts";
import { mentionedFiles, outputPath } from "../outputs.ts";
import type { LibraryItem, OutputFile, Project, Thread } from "../types.ts";
import type { OrchestratorContext } from "./context.ts";
import type { Runner } from "./shared.ts";

type Context = Pick<OrchestratorContext,
  | "emitUi"
  | "hostOf"
  | "mustThread"
  | "opts"
  | "outputsOf"
  | "reviewOn"
  | "runner"
  | "runnerIdOf"
  | "runnerOfThread"
  | "store"
  | "threadRoot"
  | "turnOutputs"
  | "updateMessage"
>;

export async function library(ctx: Context, projectId: string): Promise<LibraryItem[]> {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(`프로젝트를 찾을 수 없습니다 (${projectId}).`);
  const items = new Map<string, LibraryItem>();
  const add = (key: string, item: LibraryItem) => {
    const had = items.get(key);
    if (!had || had.ts < item.ts) items.set(key, item);
  };
  for (const t of ctx.store.threadsOf(projectId)) {
    for (const m of ctx.store.fileMessages(t.id)) {
      for (const o of m.outputs ?? []) {
        add(`o:${o.threadId}/${o.path}`, { kind: "output", name: o.path.split("/").at(-1)!, where: o.path.includes("/") ? o.path.split("/").slice(0, -1).join("/") : undefined, threadId: o.threadId, path: o.path, url: `/thread-files/${o.threadId}/${o.path.split("/").map(encodeURIComponent).join("/")}`, ts: m.ts });
      }
      for (const a of m.attachments ?? []) add(`a:${a.url}`, { kind: "attachment", name: a.name, url: a.url, size: a.size, threadId: t.id, ts: m.ts });
    }
  }
  const host = ctx.runner(ctx.runnerIdOf(project)).host;
  const shared = (await host?.sharedFolder(projectId).catch(() => null))?.files ?? [];
  for (const f of shared) {
    add(`s:${f.path}`, { kind: "shared", name: f.path.split("/").at(-1)!, where: f.path.includes("/") ? f.path.split("/").slice(0, -1).join("/") : undefined, url: `/shared-files/${projectId}/${f.path.split("/").map(encodeURIComponent).join("/")}`, size: f.size, ts: f.mtime });
  }
  return [...items.values()].sort((a, b) => b.ts - a.ts);
}

/** Deletes one path or all contents of the local project's shared folder. */
export async function deleteShared(ctx: Context, projectId: string, path: string | null): Promise<void> {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(`프로젝트를 찾을 수 없습니다 (${projectId}).`);
  const target = path?.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (path !== null && (!target || target.split("/").some((part) => part === ".." || part === "."))) throw new Error("지울 파일 경로가 올바르지 않습니다.");
  await ctx.hostOf(ctx.runner(ctx.runnerIdOf(project))).deleteShared(projectId, target ? [target] : null);
  const what = target ? `공용 폴더의 ${target}` : "공용 폴더 전체";
  ctx.emitUi({ type: "notice", message: `${what}를 지웠습니다.` });
}

/** A file to preview: a local upload, shared file, or thread output. */
export async function readFile(ctx: Context, ref: { projectId: string; file: string; thumb?: boolean } | { threadId: string; path: string } | { projectId: string; shared: string }, range?: ByteRange): Promise<FileData | null> {
  if ("projectId" in ref) {
    if ("file" in ref && ref.thumb) return (await ctx.opts.thumbnailFiles?.get(`thumb/u/${ref.projectId}/${ref.file}`, range)) ?? null;
    const project = ctx.store.project(ref.projectId);
    if (!project) return null;
    return ctx.hostOf(ctx.runner(ctx.runnerIdOf(project))).readFile("shared" in ref
      ? { kind: "shared", projectId: project.id, path: ref.shared }
      : { kind: "upload", projectId: project.id, file: ref.file }, range);
  }
  const thread = ctx.mustThread(ref.threadId);
  const root = ctx.threadRoot(thread.id);
  return root ? ctx.hostOf(ctx.runnerOfThread(thread)).readFile({ kind: "thread", root, path: ref.path }, range) : null;
}

/** Where a thread's files are, for serving previews. */
export function threadRoot(ctx: Context, threadId: string): string | null {
  const thread = ctx.store.thread(threadId);
  return thread ? (thread.worktree?.path ?? thread.cwd) : null;
}

/**
   * Files a worker's message hands over: the paths it attached, plus files of its folder the
   * text names. `outside`: attached paths that are not in its folder and cannot be served.
   */
export async function outputsOf(ctx: Context, thread: Thread, text: string, attached: string[]): Promise<{ outputs: OutputFile[]; outside: string[] }> {
  const root = ctx.threadRoot(thread.id);
  if (!root) return { outputs: [], outside: attached };
  const paths = new Set<string>();
  const outside: string[] = [];
  for (const a of attached) {
    const p = outputPath(root, a);
    if (p) paths.add(p);
    else outside.push(a);
  }
  const files = await ctx.reviewOn(thread, ctx.hostOf(ctx.runnerOfThread(thread))).then((r) => r.files, () => []);
  for (const p of mentionedFiles(text, files, 8, root)) paths.add(p);
  return { outputs: [...paths].slice(0, 10).map((path) => ({ threadId: thread.id, path })), outside };
}

/** When a worker's turn ends, its last reply gets cards for the files it attached or names. */
export async function attachTurnOutputs(ctx: Context, thread: Thread): Promise<void> {
  const turn = ctx.turnOutputs.get(thread.id);
  ctx.turnOutputs.delete(thread.id);
  const since = turn?.since ?? 0;
  const reply = ctx.store.page(thread.id, 1, undefined, "agent").messages.filter((m) => m.ts >= since).at(-1);
  if (!reply || reply.outputs?.length) return;
  const { outputs } = await ctx.outputsOf(thread, reply.text, [...(turn?.files ?? [])]);
  if (outputs.length) ctx.updateMessage(reply, { outputs });
}

/** Creates the project's shared folder on the local PC before the turn. */
export async function sharedPath(project: Project, runner: Runner): Promise<string | null> {
  return (await runner.host?.sharedFolder(project.id).catch(() => null))?.path ?? null;
}
