import { t as translate } from "../i18n.ts";
import { base64Size, checkUploadSizes, thumbnailOf, UPLOAD_CHUNK } from "../files.ts";
import { uploadName } from "../host.ts";
import type { Attachment, Thread, Upload } from "../types.ts";
import type { OrchestratorContext } from './context.ts';
import { id, OfflineError, Runner, toBase64, UploadGoneError } from './shared.ts';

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
  | 'runner'
  | 'runnerIdOfThread'
  | 'runners'
  | 'store'
  | 'takeUpload'
  | 'track'
  | 'uploadRunner'
  | 'uploadsBusy'
  | 'writeUploadPart'
  | 'writeUploads'
>;

export function saveUploads(ctx: Context, thread: Thread, uploads: Upload[]): Promise<Attachment[]> {
  if (!uploads.length) return Promise.resolve([]);
  return ctx.track(ctx.writeUploads(thread, uploads), thread.id);
}

export async function writeUploads(ctx: Context, thread: Thread, uploads: Upload[]): Promise<Attachment[]> {
  if (new Set(uploads.flatMap((u) => u.uploadId ? [u.uploadId] : [])).size !== uploads.filter((u) => u.uploadId).length) throw new Error(translate("uploads.the_same_attachment_cant_be_sent_twice"));
  checkUploadSizes(uploads.map((u) => u.uploadId ? ctx.completedUpload(u.uploadId, thread).size : base64Size(u.data)));
  const inline = uploads.filter((u) => !u.uploadId);
  // Thumbnails live in FileStore only; runners need just the originals for Codex.
  const saved = inline.length ? await ctx.hostOf(ctx.uploadRunner(thread)).saveUploads(thread.projectId, inline.map(({ thumb, ...u }) => u)) : [];
  await Promise.all(saved.map(async (a, i) => {
    const file = decodeURIComponent(a.url.split("/").pop() ?? "");
    // The page can request this URL as soon as its message is broadcast.
    if (file && inline[i]) {
      await ctx.keepThumbnail(thread.projectId, file, a, inline[i]!.thumb);
    }
  }));
  return uploads.map((u) => (u.uploadId ? ctx.takeUpload(u.uploadId, thread) : saved.shift()!));
}

export async function keepThumbnail(ctx: Context, projectId: string, file: string, attachment: Attachment, value: unknown): Promise<void> {
  const thumb = thumbnailOf(value);
  const files = ctx.opts.thumbnailFiles;
  if (!thumb || !files) return;
  try {
    await files.put(`thumb/u/${projectId}/${file}`, { ...thumb, mtime: Date.now() });
    attachment.thumb = `${attachment.url}?thumb=1`;
  } catch { /* A thumbnail storage failure must not prevent sending the original. */ }
}

/** The PC a thread's uploads go to: its own, or for cloud work any PC that is on. */
export function uploadRunner(ctx: Context, thread: Thread): Runner {
  let runner = ctx.runners.get(ctx.runnerIdOfThread(thread));
  if (!runner?.host && ctx.movable(thread)) {
    const alt = ctx.pickRunner(ctx.coordinatorRunnerId(thread));
    if (alt) ctx.moveThread(thread, (runner = alt));
  }
  if (!runner?.host) throw new OfflineError(translate("uploads.no_pc_is_online_to_receive_the"));
  return runner;
}

/**
   * Starts a large file the page sends in pieces of `chunk` bytes, ahead of its message
   * for a thread or project chat. Only one chunk is buffered at a time.
   */
export async function beginUpload(ctx: Context, to: { threadId: string } | { projectId: string }, name: string, mime: string, size: number, thumb?: Upload["thumb"]): Promise<{ id: string; chunk: number }> {
  if (!(size > 0)) throw new Error(translate("uploads.empty_files_cant_be_sent"));
  checkUploadSizes([size]);
  const thread = ctx.mustThread("threadId" in to ? to.threadId : (ctx.store.project(to.projectId)?.coordinatorThreadId ?? ""));
  // Upload metadata is written immediately; its project must survive the same sleep.
  ctx.store.flush();
  const runner = ctx.uploadRunner(thread);
  ctx.store.uploads.expire(Date.now());
  const upload = id("up");
  const file = uploadName(name);
  ctx.store.uploads.set(upload, { projectId: thread.projectId, runnerId: runner.info.id, file, name, mime, size, thumb: thumbnailOf(thumb), received: 0, at: Date.now() });
  return { id: upload, chunk: UPLOAD_CHUNK };
}

/** One piece, at `offset`. A piece that is not the next one changes nothing: `received` says where to go on. */
export function uploadPart(ctx: Context, uploadId: string, offset: number, bytes: Uint8Array): Promise<{ received: number; done: boolean }> {
  return ctx.track(ctx.writeUploadPart(uploadId, offset, bytes));
}

export async function writeUploadPart(ctx: Context, uploadId: string, offset: number, bytes: Uint8Array): Promise<{ received: number; done: boolean }> {
  ctx.store.uploads.expire(Date.now());
  const u = ctx.store.uploads.get(uploadId);
  if (!u) throw new UploadGoneError(translate("uploads.the_upload_wasnt_found_starting_over"));
  if (!ctx.store.project(u.projectId)) throw new UploadGoneError(translate("uploads.the_project_was_deleted_and_the_upload"));
  if (ctx.uploadsBusy.has(uploadId) || offset !== u.received || u.attachment) return { received: u.received, done: !!u.attachment };
  const end = offset + bytes.length;
  if (!Number.isSafeInteger(offset) || offset < 0 || !bytes.length || bytes.length > UPLOAD_CHUNK || end > u.size || (bytes.length !== UPLOAD_CHUNK && end !== u.size)) throw new Error(translate("uploads.the_upload_chunk_size_is_incorrect"));
  ctx.uploadsBusy.add(uploadId);
  try {
    const last = end === u.size;
    const host = ctx.hostOf(ctx.runner(u.runnerId));
    const path = await host.writeUpload(u.projectId, u.file, offset, toBase64(bytes), last);
    if (!ctx.store.project(u.projectId)) {
      ctx.store.uploads.delete(uploadId);
      throw new UploadGoneError(translate("uploads.the_project_was_deleted_and_the_upload"));
    }
    u.received = end;
    u.at = Date.now();
    if (last && path) {
      u.attachment = { name: u.name, mime: u.mime, size: u.size, path, url: `/files/${u.projectId}/${encodeURIComponent(u.file)}` };
      await ctx.keepThumbnail(u.projectId, u.file, u.attachment, u.thumb);
      u.thumb = undefined;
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
  if (!u?.attachment || u.projectId !== thread.projectId) throw new UploadGoneError(translate("uploads.the_file_upload_didnt_finish_send_it"));
  return u;
}

