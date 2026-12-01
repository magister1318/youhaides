import { CLEANED_FILE_NOTE, SHARED_PULL_LIMIT, STORAGE_BUDGET, storageBudget, STORED_FILE_LIMIT, STORED_FILES_PER_THREAD, UPLOAD_CHUNK, type FileStore } from "../files.ts";
import { type ByteRange, type FileData, type FileRef, type Host } from "../host.ts";
import { mentionedFiles, outputPath } from "../outputs.ts";
import type { LibraryItem, OutputFile, Project, Thread } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { errMsg, fromBase64, isCloud, OfflineError, Runner, SHARED_TOMBSTONE_MS, SHARED_TOMBSTONES, sharedMatch } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'cleaning'
  | 'cleanupStorage'
  | 'copyFile'
  | 'emitUi'
  | 'fileCopies'
  | 'hostOf'
  | 'keepFile'
  | 'mustThread'
  | 'opts'
  | 'outputsOf'
  | 'pushShared'
  | 'reserveFile'
  | 'reviewOn'
  | 'runner'
  | 'runnerIdOf'
  | 'runnerIdOfThread'
  | 'runnerOfThread'
  | 'runners'
  | 'settings'
  | 'sharedPushes'
  | 'storageStatus'
  | 'store'
  | 'threadRoot'
  | 'track'
  | 'turnOutputs'
  | 'updateMessage'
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
  const shared = isCloud(project)
    ? (ctx.opts.files?.list(`s/${projectId}/`) ?? [])
    : await (async () => {
        const host = ctx.runners.get(ctx.runnerIdOf(project))?.host;
        return host ? (await host.sharedFolder(projectId).catch(() => ({ files: [] }))).files : [];
      })();
  for (const f of shared) {
    add(`s:${f.path}`, { kind: "shared", name: f.path.split("/").at(-1)!, where: f.path.includes("/") ? f.path.split("/").slice(0, -1).join("/") : undefined, url: `/shared-files/${projectId}/${f.path.split("/").map(encodeURIComponent).join("/")}`, size: f.size, ts: f.mtime });
  }
  return [...items.values()].sort((a, b) => b.ts - a.ts);
}

/**
   * Deletes a file or folder of the project's shared folder (null: all of it): the hub's copies
   * and the copies on every PC that is on. PCs that are off, or whose ADE predates deleting,
   * drop theirs at their next sync, so nothing deleted comes back.
   */
export async function deleteShared(ctx: Context, projectId: string, path: string | null): Promise<void> {
  const project = ctx.store.project(projectId);
  if (!project) throw new Error(`프로젝트를 찾을 수 없습니다 (${projectId}).`);
  const target = path === null ? "" : path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (path !== null && (!target || target.split("/").some((part) => part === ".." || part === "."))) throw new Error("지울 파일 경로가 올바르지 않습니다.");
  const at = Date.now();
  const kept = (project.sharedDeleted ?? []).filter((d) => at - d.at < SHARED_TOMBSTONE_MS && !sharedMatch(target, d.path));
  project.sharedDeleted = [...kept, { path: target, at }].slice(-SHARED_TOMBSTONES);
  ctx.store.touch();
  const files = ctx.opts.files;
  if (files) {
    const prefix = `s/${projectId}/`;
    if (!target) await files.remove(prefix);
    else for (const f of files.list(prefix)) if (sharedMatch(f.path, target)) await files.removeOne(prefix + f.path);
  }
  const runners = isCloud(project) ? [...ctx.runners.values()] : [ctx.runners.get(ctx.runnerIdOf(project))].filter((r): r is Runner => !!r);
  const pending: string[] = [];
  for (const r of runners) {
    if (!r.host) continue;
    try {
      await r.host.deleteShared(projectId, target ? [target] : null);
    } catch (err) {
      pending.push(r.info.name);
      console.error(`deleting shared ${target || "(all)"} of ${projectId} on ${r.info.name}: ${errMsg(err)}`);
    }
  }
  const what = target ? `공용 폴더의 ${target}` : "공용 폴더 전체";
  ctx.emitUi({
    type: "notice",
    message: pending.length ? `${what}를 지웠습니다. ${pending.join(", ")}의 사본은 그 PC의 ADE가 업데이트되면 지워집니다.` : `${what}를 지웠습니다.`,
  });
}

/** A file to preview: an upload of a project, or a file under a thread's folder. */
export async function readFile(ctx: Context, ref: { projectId: string; file: string; thumb?: boolean } | { threadId: string; path: string } | { projectId: string; shared: string }, range?: ByteRange): Promise<FileData | null> {
  if ("shared" in ref) {
    const project = ctx.store.project(ref.projectId);
    if (!project) return null;
    if (isCloud(project)) return (await ctx.opts.files?.get(`s/${ref.projectId}/${ref.shared}`, range)) ?? null;
    return ctx.hostOf(ctx.runner(ctx.runnerIdOf(project))).readFile({ kind: "shared", projectId: project.id, path: ref.shared }, range);
  }
  if ("projectId" in ref) {
    if (ref.thumb) return (await (ctx.opts.thumbnailFiles ?? ctx.opts.files)?.get(`thumb/u/${ref.projectId}/${ref.file}`, range)) ?? null;
    const copy = await ctx.opts.files?.get(`u/${ref.projectId}/${ref.file}`, range);
    if (copy) return copy;
    const project = ctx.store.project(ref.projectId);
    if (!project) return null;
    const key = `u/${ref.projectId}/${ref.file}`;
    const confirmed = ctx.opts.files?.copies?.(key) ?? [];
    const runners = isCloud(project) ? [...ctx.runners.values()].sort((a, b) => Number(confirmed.includes(b.info.id)) - Number(confirmed.includes(a.info.id))) : [ctx.runners.get(ctx.runnerIdOf(project))];
    for (const runner of runners) {
      if (!runner?.host) continue;
      const data = await runner.host.readFile({ kind: "upload", projectId: ref.projectId, file: ref.file }, range);
      if (data) return data;
    }
    if (ctx.opts.files?.cleaned?.(key)) throw new OfflineError(CLEANED_FILE_NOTE);
    return null;
  }
  const thread = ctx.mustThread(ref.threadId);
  const host = ctx.runners.get(ctx.runnerIdOfThread(thread))?.host;
  const root = ctx.threadRoot(thread.id);
  if (host && root) {
    const data = await host.readFile({ kind: "thread", root, path: ref.path }, range);
    if (data) return data;
  }
  const copy = await ctx.opts.files?.get(`t/${thread.id}/${ref.path}`, range);
  if (copy) return copy;
  if (ctx.opts.files?.cleaned?.(`t/${thread.id}/${ref.path}`)) throw new OfflineError(CLEANED_FILE_NOTE);
  if (!host) throw new OfflineError(`${ctx.runners.get(ctx.runnerIdOfThread(thread))?.info.name ?? "PC"}이(가) 꺼져 있어 파일을 열 수 없습니다.`);
  return null;
}

/** Where a thread's files are, for serving previews. */
export function threadRoot(ctx: Context, threadId: string): string | null {
  const thread = ctx.store.thread(threadId);
  return thread ? (thread.worktree?.path ?? thread.cwd) : null;
}

export function storageStatus(ctx: Context) {
  const categories = ctx.opts.files?.usage?.();
  if (!categories) return null;
  return { categories, used: Object.values(categories).reduce((a, b) => a + b, 0), budget: ctx.settings.get<number>("storage.budget") ?? STORAGE_BUDGET, migration: ctx.opts.files?.migrationStatus?.() };
}

export function setStorageBudget(ctx: Context, bytes: number): void {
  ctx.settings.set("storage.budget", storageBudget(bytes));
}

export function cleanupDue(ctx: Context): number { return (ctx.settings.get<number>("storage.cleanedAt") ?? 0) + 86400_000; }

/** Capacity checks reserve synchronously after cleanup, so competing uploads cannot overspend. */
export async function reserveFile(ctx: Context, key: string, size: number): Promise<void> {
  const files = ctx.opts.files;
  const budget = ctx.storageStatus()?.budget ?? STORAGE_BUDGET;
  if (!files?.reserve || files.reserve(key, size, budget)) return;
  await ctx.cleanupStorage();
  if (files.reserve(key, size, budget)) return;
  const used = ctx.storageStatus()?.used ?? 0;
  throw new Error(`허브 저장 공간이 부족합니다. 현재 ${(used / 1e9).toFixed(2)}GB / ${(budget / 1e9).toFixed(1)}GB 사용 중입니다. 필요 없는 프로젝트·스레드·공용 파일을 삭제하거나 설정에서 저장 한도를 조정해 주세요.`);
}

/** Only confirmed upload copies and expendable outputs/thumbnails may leave the hub. */
export function cleanupStorage(ctx: Context, now = Date.now()): Promise<void> {
  if (ctx.cleaning) return ctx.cleaning;
  const files = ctx.opts.files;
  if (!files) return Promise.resolve();
  ctx.cleaning = (async () => {
    // Even a failed R2 request must not make the periodic alarm retry every second.
    ctx.settings.set("storage.cleanedAt", now);
    const pending = ctx.store.threads.flatMap((t) => [...(t.pendingInputs ?? []), ...(t.pendingInput ? [t.pendingInput] : [])]);
    const needed = (file: string, path: string) => pending.some((p) => p.text.includes(path) || p.text.includes(file) || p.images.some((image) => image === path || image.includes(file))) || ctx.store.threads.some((t) => !t.codexThreadId && t.handover && (t.handover.includes(path) || t.handover.includes(file)));
    const messages = new Map<string, { at: number; path: string }>();
    for (const t of ctx.store.threads) for (const m of ctx.store.fileMessages(t.id)) for (const a of m.attachments ?? []) {
      const file = decodeURIComponent(a.url.split("/").pop()!);
      const key = `u/${t.projectId}/${file}`;
      const previous = messages.get(key);
      messages.set(key, { at: Math.max(previous?.at ?? 0, m.ts), path: a.path });
    }
    const candidates: Array<{ key: string; order: number; at: number }> = [];
    for (const f of files.list("")) {
      const key = f.path;
      if (ctx.fileCopies.has(key)) continue;
      if (key.startsWith("u/")) {
        const m = messages.get(key);
        if (m && m.at < now - 30 * 86400_000 && files.copies?.(key).length && !needed(key.split("/").pop()!, m.path)) candidates.push({ key, order: 0, at: m.at });
      } else if (key.startsWith("t/")) {
        const threadId = key.split("/")[1]!;
        const t = ctx.store.thread(threadId);
        const path = key.slice(`t/${threadId}/`.length);
        const waiting = t?.pendingInputs?.length || t?.pendingInput;
        if ((!t || t.archived) && !waiting && !needed(path.split("/").pop()!, `/thread-files/${threadId}/${path}`)) candidates.push({ key, order: 1, at: f.mtime });
      }
    }
    candidates.sort((a, b) => a.order - b.order || a.at - b.at);
    for (const c of candidates) await files.removeOne(c.key, true);
    // Recheck after uploads were removed: their thumbnails became expendable just now.
    for (const f of files.list("thumb/").sort((a, b) => a.mtime - b.mtime)) {
      const key = `thumb/${f.path}`;
      if (!files.list(key.slice(6)).some((original) => original.path === "")) await files.removeOne(key, true);
    }
  })().finally(() => { ctx.cleaning = undefined; });
  return ctx.cleaning;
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

/**
   * The project's shared folder on `runner`. For cloud projects it is first brought level with
   * the hub's copy both ways: newer files on either side win (deleting is not carried over).
   * Null when that PC's runner is too old to have one.
   */
  /**
   * A cloud project's shared folder on `runner`'s PC. Files other PCs put there and the PC lacks
   * are copied to it first, so the turn sees them; the PC's new files go to the hub afterwards,
   * without holding up the message (a large video or program took minutes, and reset the hub).
   */
export async function syncShared(ctx: Context, project: Project, runner: Runner): Promise<string | null> {
  const host = runner.host;
  if (!host) return null;
  let local: Awaited<ReturnType<Host["sharedFolder"]>>;
  try {
    local = await host.sharedFolder(project.id);
  } catch {
    return null;
  }
  // Files the person deleted that this PC still has (it was off, or its ADE could not delete).
  const deleted = project.sharedDeleted ?? [];
  const stale = local.files.filter((f) => deleted.some((d) => sharedMatch(f.path, d.path) && f.mtime <= d.at));
  if (stale.length) {
    await host.deleteShared(project.id, stale.map((f) => f.path)).catch(() => {});
    local = { ...local, files: local.files.filter((f) => !stale.includes(f)) };
  }
  const files = ctx.opts.files;
  if (!files || !isCloud(project)) return local.path;
  const prefix = `s/${project.id}/`;
  const kept = new Map(files.list(prefix).map((f) => [f.path, f]));
  const here = new Map(local.files.map((f) => [f.path, f]));
  try {
    for (const [path, f] of kept) {
      const mine = here.get(path);
      // Large files are kept for opening from anywhere, not pushed to every PC. A copy whose
      // upload never finished has no time yet (mtime 0) and is not pushed either.
      if ((mine && mine.mtime >= f.mtime) || f.size > SHARED_PULL_LIMIT || !f.mtime) continue;
      const copy = await files.get(prefix + path);
      if (copy) await host.writeShared(project.id, path, copy.data, f.mtime);
    }
  } catch (err) {
    console.error(`shared folder of ${project.id} on ${runner.info.name}: ${errMsg(err)}`);
  }
  ctx.pushShared(project, runner, files, host, local.files, kept);
  return local.path;
}

export function pushShared(ctx: Context, project: Project, runner: Runner, files: FileStore, host: Host, local: Array<{ path: string; size: number; mtime: number }>, kept: Map<string, { path: string; size: number; mtime: number }>): void {
  const key = `${project.id}:${runner.info.id}`;
  if (ctx.sharedPushes.has(key)) return;
  // Newer on the PC, or an earlier upload stopped partway (its size is short).
  const todo = local.filter((f) => {
    const theirs = kept.get(f.path);
    return !theirs || theirs.mtime < f.mtime || theirs.size !== f.size;
  });
  if (!todo.length) return;
  ctx.sharedPushes.add(key);
  const prefix = `s/${project.id}/`;
  void ctx.track((async () => {
    for (const f of todo) {
      if (runner.host !== host) return;
      try {
        await ctx.keepFile(files, host, { kind: "shared", projectId: project.id, path: f.path }, prefix + f.path, f);
      } catch (err) {
        console.error(`shared file ${f.path} of ${project.id} on ${runner.info.name}: ${errMsg(err)}`);
      }
    }
  })().finally(() => ctx.sharedPushes.delete(key)));
}

/** After each turn of a cloud thread, the hub copies its new or changed output files. */
export async function keepOutputs(ctx: Context, thread: Thread): Promise<void> {
  const files = ctx.opts.files;
  const host = ctx.runners.get(ctx.runnerIdOfThread(thread))?.host;
  if (!files || !host || !thread.cwd || thread.worktree || !isCloud(ctx.store.project(thread.projectId))) return;
  const prefix = `t/${thread.id}/`;
  const known = new Map(files.list(prefix).map((f) => [f.path, f]));
  const { files: current } = await ctx.reviewOn(thread, host);
  for (const f of current.slice(0, STORED_FILES_PER_THREAD)) {
    const path = f.path.replace(/\\/g, "/");
    const had = known.get(path);
    if (had && had.size === f.size && had.mtime === f.mtime) continue;
    await ctx.keepFile(files, host, { kind: "thread", root: thread.cwd, path }, prefix + path, f);
  }
}

/** Two PCs may offer the same shared file; their writes must never interleave. */
export function keepFile(ctx: Context, files: FileStore, host: Host, ref: FileRef, key: string, f: { size: number; mtime: number }): Promise<void> {
  const previous = ctx.fileCopies.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => ctx.copyFile(files, host, ref, key, f)).finally(() => {
    if (ctx.fileCopies.get(key) === next) ctx.fileCopies.delete(key);
  });
  ctx.fileCopies.set(key, next);
  return next;
}

/** Whole only when small; larger files never coexist with their entire base64 in hub memory. */
export async function copyFile(ctx: Context, files: FileStore, host: Host, ref: FileRef, key: string, f: { size: number; mtime: number }): Promise<void> {
  if (f.size > (files.fileLimit ?? STORED_FILE_LIMIT)) return;
  await ctx.reserveFile(key, f.size);
  try {
    // Whole only when small: base64 and its decoded bytes coexist in hub memory.
    if (f.size <= UPLOAD_CHUNK || (!files.write && f.size <= STORED_FILE_LIMIT)) {
      const data = await host.readFile(ref);
      if (data) await files.put(key, { mime: data.mime, data: data.data, mtime: f.mtime });
      return;
    }
    if (!files.write || f.size > (files.fileLimit ?? 0)) return;
    for (let offset = 0; offset < f.size; offset += UPLOAD_CHUNK) {
      const part = await host.readFile(ref, { offset, length: UPLOAD_CHUNK });
      if (!part) return;
      const bytes = fromBase64(part.data);
      // A PC that caps ranges below one piece would leave holes; stop instead.
      if (bytes.length !== Math.min(UPLOAD_CHUNK, f.size - offset)) return;
      // mtime=0 means unfinished, so an interrupted copy is retried next time.
      const last = offset + bytes.length >= f.size;
      await files.write(key, part.mime, offset, bytes, last ? f.mtime : 0);
    }
  } finally { files.release?.(key); }
}

/** Removes kept copies; the store may be slow (R2), so nobody waits for it. */
export function dropFiles(ctx: Context, prefix: string, files = ctx.opts.files): void {
  const copying = [...ctx.fileCopies].filter(([key]) => key.startsWith(prefix)).map(([, promise]) => promise);
  const remove = copying.length ? Promise.allSettled(copying).then(() => files?.remove(prefix)) : Promise.resolve(files?.remove(prefix));
  void ctx.track(remove).catch((err) => console.error(`removing ${prefix}: ${errMsg(err)}`));
}

