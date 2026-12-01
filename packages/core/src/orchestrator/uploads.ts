import { base64Size, checkUploadSizes, CLEANED_FILE_NOTE, thumbnailOf, UPLOAD_CHUNK } from "../files.ts";
import { uploadName } from "../host.ts";
import type { Attachment, Thread, Upload } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { errMsg, id, OfflineError, Runner, toBase64, UploadGoneError } from './shared.ts';

type Context = Pick<OrchestratorContext,
  | 'completedUpload'
  | 'coordinatorRunnerId'
  | 'hostOf'
  | 'keepThumbnail'
  | 'movable'
  | 'moveThread'
  | 'mustThread'
  | 'opts'
  | 'pickRunner'
  | 'readFile'
  | 'reserveFile'
  | 'runner'
  | 'runnerIdOfThread'
  | 'runners'
  | 'store'
  | 'takeUpload'
  | 'track'
  | 'uploadOn'
  | 'uploadRunner'
  | 'uploadsBusy'
  | 'writeUploadPart'
  | 'writeUploads'
>;

/** The hub accepts files even with every PC off. Local apps keep writing straight to disk. */
export function saveUploads(ctx: Context, thread: Thread, uploads: Upload[]): Promise<Attachment[]> {
  if (!uploads.length) return Promise.resolve([]);
  return ctx.track(ctx.writeUploads(thread, uploads), thread.id);
}

export async function writeUploads(ctx: Context, thread: Thread, uploads: Upload[]): Promise<Attachment[]> {
  if (new Set(uploads.flatMap((u) => u.uploadId ? [u.uploadId] : [])).size !== uploads.filter((u) => u.uploadId).length) throw new Error("같은 첨부 파일을 두 번 보낼 수 없습니다.");
  checkUploadSizes(uploads.map((u) => u.uploadId ? ctx.completedUpload(u.uploadId, thread).size : base64Size(u.data)));
  const inline = uploads.filter((u) => !u.uploadId);
  if (ctx.opts.files) {
    // Bound both the JSON payload and decoding work. Larger sets use the chunk route.
    if (inline.reduce((n, u) => n + base64Size(u.data), 0) > UPLOAD_CHUNK) throw new Error("큰 첨부 파일은 조각 업로드로 보내 주세요.");
    const saved = inline.map((u) => {
      const file = uploadName(u.name);
      return { name: u.name, mime: u.mime, size: base64Size(u.data), path: `uploads/${file}`, url: `/files/${thread.projectId}/${encodeURIComponent(file)}` };
    });
    const keys = saved.map((a) => `u/${thread.projectId}/${decodeURIComponent(a.url.split("/").pop()!)}`);
    try {
      // Reserve every inline file before writing the first byte of this message.
      for (let i = 0; i < saved.length; i++) await ctx.reserveFile(keys[i]!, saved[i]!.size);
      for (let i = 0; i < saved.length; i++) {
        if (!ctx.store.thread(thread.id)) throw new UploadGoneError("프로젝트나 스레드가 지워져 업로드를 중단했습니다.");
        const a = saved[i]!;
        await ctx.opts.files.put(keys[i]!, { mime: a.mime, data: inline[i]!.data, mtime: Date.now() });
        await ctx.keepThumbnail(thread.projectId, keys[i]!.split("/").pop()!, a, inline[i]!.thumb);
      }
      if (!ctx.store.thread(thread.id)) throw new UploadGoneError("프로젝트나 스레드가 지워져 업로드를 중단했습니다.");
    } catch (err) {
      for (const key of keys) {
        await ctx.opts.files.removeOne(key);
        await (ctx.opts.thumbnailFiles ?? ctx.opts.files).removeOne(`thumb/${key}`);
      }
      throw err;
    } finally {
      for (const key of keys) ctx.opts.files.release?.(key);
    }
    return uploads.map((u) => u.uploadId ? ctx.takeUpload(u.uploadId, thread) : saved.shift()!);
  }
  // Thumbnails live in FileStore only; runners need just the originals for Codex.
  const saved = inline.length ? await ctx.hostOf(ctx.uploadRunner(thread)).saveUploads(thread.projectId, inline.map(({ thumb, ...u }) => u)) : [];
  await Promise.all(saved.map(async (a, i) => {
    const file = decodeURIComponent(a.url.split("/").pop() ?? "");
    // The page can request this URL as soon as its message is broadcast.
    if (file && inline[i]) {
      await ctx.opts.files?.put(`u/${thread.projectId}/${file}`, { mime: a.mime, data: inline[i]!.data, mtime: Date.now() });
      await ctx.keepThumbnail(thread.projectId, file, a, inline[i]!.thumb);
    }
  }));
  return uploads.map((u) => (u.uploadId ? ctx.takeUpload(u.uploadId, thread) : saved.shift()!));
}

export async function keepThumbnail(ctx: Context, projectId: string, file: string, attachment: Attachment, value: unknown): Promise<void> {
  const thumb = thumbnailOf(value);
  const files = ctx.opts.thumbnailFiles ?? ctx.opts.files;
  if (!thumb || !files) return;
  try {
    if (files === ctx.opts.files) await ctx.reserveFile(`thumb/u/${projectId}/${file}`, base64Size(thumb.data));
    await files.put(`thumb/u/${projectId}/${file}`, { ...thumb, mtime: Date.now() });
    attachment.thumb = `${attachment.url}?thumb=1`;
  } catch { /* A thumbnail storage failure must not prevent sending the original. */ }
  finally { files.release?.(`thumb/u/${projectId}/${file}`); }
}

/** The PC a thread's uploads go to: its own, or for cloud work any PC that is on. */
export function uploadRunner(ctx: Context, thread: Thread): Runner {
  let runner = ctx.runners.get(ctx.runnerIdOfThread(thread));
  if (!runner?.host && ctx.movable(thread)) {
    const alt = ctx.pickRunner(ctx.coordinatorRunnerId(thread));
    if (alt) ctx.moveThread(thread, (runner = alt));
  }
  if (!runner?.host) throw new OfflineError("켜져 있는 PC가 없어 파일을 보낼 수 없습니다.");
  return runner;
}

/**
   * Starts a large file the page sends in pieces of `chunk` bytes, ahead of its message
   * (to a thread, or with a project: its project chat). Hubs write to FileStore first; local
   * apps write to the PC. Neither path buffers the whole file.
   */
export async function beginUpload(ctx: Context, to: { threadId: string } | { projectId: string }, name: string, mime: string, size: number, thumb?: Upload["thumb"]): Promise<{ id: string; chunk: number }> {
  if (!(size > 0)) throw new Error("빈 파일은 보낼 수 없습니다.");
  checkUploadSizes([size]);
  const thread = ctx.mustThread("threadId" in to ? to.threadId : (ctx.store.project(to.projectId)?.coordinatorThreadId ?? ""));
  // Upload metadata is written immediately; its project must survive the same sleep.
  ctx.store.flush();
  const runner = ctx.opts.files ? null : ctx.uploadRunner(thread);
  ctx.store.uploads.expire(Date.now());
  const upload = id("up");
  const file = uploadName(name);
  await ctx.reserveFile(`u/${thread.projectId}/${file}`, size);
  if (!ctx.store.thread(thread.id)) {
    ctx.opts.files?.release?.(`u/${thread.projectId}/${file}`);
    throw new UploadGoneError("프로젝트나 스레드가 지워져 업로드를 중단했습니다.");
  }
  ctx.store.uploads.set(upload, { projectId: thread.projectId, runnerId: runner?.info.id ?? "", file, name, mime, size, thumb: thumbnailOf(thumb), received: 0, at: Date.now() });
  return { id: upload, chunk: UPLOAD_CHUNK };
}

/** One piece, at `offset`. A piece that is not the next one changes nothing: `received` says where to go on. */
export function uploadPart(ctx: Context, uploadId: string, offset: number, bytes: Uint8Array): Promise<{ received: number; done: boolean }> {
  return ctx.track(ctx.writeUploadPart(uploadId, offset, bytes));
}

export async function writeUploadPart(ctx: Context, uploadId: string, offset: number, bytes: Uint8Array): Promise<{ received: number; done: boolean }> {
  ctx.store.uploads.expire(Date.now());
  const u = ctx.store.uploads.get(uploadId);
  if (!u) throw new UploadGoneError("올리던 파일을 찾을 수 없습니다. 처음부터 다시 올립니다.");
  if (!ctx.store.project(u.projectId)) throw new UploadGoneError("프로젝트가 지워져 업로드를 중단했습니다.");
  if (ctx.uploadsBusy.has(uploadId) || offset !== u.received || u.attachment) return { received: u.received, done: !!u.attachment };
  const end = offset + bytes.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || !bytes.length || bytes.length > UPLOAD_CHUNK || end > u.size || (bytes.length !== UPLOAD_CHUNK && end !== u.size)) throw new Error("파일 조각의 크기가 맞지 않습니다.");
  ctx.uploadsBusy.add(uploadId);
  try {
    const last = end === u.size;
    const key = `u/${u.projectId}/${u.file}`;
    let path: string | null;
    if (ctx.opts.files) {
      await ctx.reserveFile(key, u.size);
      if (!ctx.opts.files.write) throw new Error("허브가 조각 업로드를 지원하지 않습니다.");
      await ctx.opts.files.write(key, u.mime, offset, bytes);
      if (!ctx.store.project(u.projectId)) {
        await ctx.opts.files.removeOne(key);
        ctx.store.uploads.delete(uploadId);
        throw new UploadGoneError("프로젝트가 지워져 업로드를 중단했습니다.");
      }
      path = `uploads/${u.file}`;
      if (last) ctx.opts.files.release?.(key);
    } else {
      const runner = ctx.runner(u.runnerId);
      path = await ctx.hostOf(runner).writeUpload(u.projectId, u.file, offset, toBase64(bytes), last).catch((err: unknown) => {
        if (/unknown host call|writeUpload|method not found|unknown variant/i.test(errMsg(err))) throw new Error(`${runner.info.name}의 ADE 앱이 오래되어 큰 파일을 받을 수 없습니다. 앱을 업데이트해 주세요.`);
        throw err;
      });
    }
    u.received = end;
    u.at = Date.now();
    if (last && path) {
      u.attachment = { name: u.name, mime: u.mime, size: u.size, path, url: `/files/${u.projectId}/${encodeURIComponent(u.file)}` };
      await ctx.keepThumbnail(u.projectId, u.file, u.attachment, u.thumb);
      u.thumb = undefined;
      if (!ctx.opts.files) ctx.runners.get(u.runnerId)?.uploadPaths?.set(u.file, path);
    }
    ctx.store.uploads.set(uploadId, u);
    return { received: u.received, done: last };
  } finally {
    ctx.uploadsBusy.delete(uploadId);
  }
}

export function takeUpload(ctx: Context, uploadId: string, thread: Thread): Attachment {
  const u = ctx.completedUpload(uploadId, thread);
  ctx.store.uploads.delete(uploadId);
  return u.attachment!;
}

export function completedUpload(ctx: Context, uploadId: string, thread: Thread) {
  ctx.store.uploads.expire(Date.now());
  const u = ctx.store.uploads.get(uploadId);
  if (!u?.attachment || u.projectId !== thread.projectId) throw new UploadGoneError("파일을 끝까지 올리지 못했습니다. 다시 보내 주세요.");
  return u;
}

/**
   * Attachments a message names that were saved on another PC: copied to this one from the
   * hub's copy, and the message points at the copy. PCs from before this keep the old paths.
   */
export async function bringUploads(ctx: Context, thread: Thread, runner: Runner, text: string, images: string[]): Promise<{ text: string; images: string[] }> {
  if (!ctx.opts.files || !/uploads/.test(text + images.join("\n"))) return { text, images };
  const named = new Map<string, Attachment>();
  for (const t of ctx.store.threadsOf(thread.projectId)) {
    for (const m of ctx.store.fileMessages(t.id)) for (const a of m.attachments ?? []) if (text.includes(a.path) || images.includes(a.path)) named.set(a.path, a);
  }
  for (const a of named.values()) {
    const file = decodeURIComponent(a.url.split("/").pop() ?? "");
    const here = file && await ctx.uploadOn(runner, thread.projectId, file);
    if (!here) throw new OfflineError(CLEANED_FILE_NOTE);
    if (here === a.path) continue;
    text = text.split(a.path).join(here);
    images = images.map((p) => (p === a.path ? here : p));
  }
  return { text, images };
}

/** Where an upload is on a PC, copying it there from the hub's copy when it is missing. */
export async function uploadOn(ctx: Context, runner: Runner, projectId: string, file: string): Promise<string | null> {
  const host = ctx.hostOf(runner);
  const paths = (runner.uploadPaths ??= new Map());
  const known = paths.get(file) ?? (await host.uploadPath(projectId, file));
  if (known) {
    paths.set(file, known);
    ctx.opts.files?.confirm?.(`u/${projectId}/${file}`, runner.info.id);
    return known;
  }
  const key = `u/${projectId}/${file}`;
  for (let offset = 0; ; offset += UPLOAD_CHUNK) {
    const range = { offset, length: UPLOAD_CHUNK };
    // Cleaned copies can still reach a new worker when the PC holding the original is on.
    const part = (await ctx.opts.files?.get(key, range)) ?? await ctx.readFile({ projectId, file }, range);
    if (!part) return null;
    // A store without ranges sends the whole file at once.
    const size = part.size ?? base64Size(part.data);
    if (base64Size(part.data) > UPLOAD_CHUNK) throw new Error("허브 파일 저장소가 4MB 조각 읽기를 지원해야 합니다.");
    const last = part.size === undefined || offset + UPLOAD_CHUNK >= size;
    const path = await host.writeUpload(projectId, file, offset, part.data, last);
    if (last) {
      if (path) {
        paths.set(file, path);
        ctx.opts.files?.confirm?.(key, runner.info.id);
      }
      return path;
    }
  }
}
