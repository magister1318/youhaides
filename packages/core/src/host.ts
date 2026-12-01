import type { Attachment, FolderListing, PcDiagnostics, Thread, ThreadReview, Upload } from "./types.ts";

/**
 * Work that has to happen on a PC: its folders, git and files.
 * The local app runs these in-process (LocalHost); the hub sends them to the PC's runner.
 */
export interface Host {
  /** Absolute form of a folder the person typed, as that PC sees it. */
  resolvePath(path: string): Promise<string>;
  /** A fresh folder for a research or writing thread's output. */
  threadFolder(projectId: string, threadId: string): Promise<string>;
  /** A git worktree for a code thread, or null when the project folder is not a repo. */
  /** `from`: the branch or commit to start at (a fork starts at its parent's branch); HEAD when unset. */
  createWorktree(repoPath: string, projectId: string, threadId: string, title: string, from?: string): Promise<Thread["worktree"]>;
  /** A cloud project's repository on this PC: cloned the first time, brought up to date after. */
  syncRepo(projectId: string, url: string): Promise<string>;
  saveUploads(projectId: string, uploads: Upload[]): Promise<Attachment[]>;
  /**
   * One piece of a large upload, written at `offset` (0 starts the file over). With `last`, the
   * file is complete and its path is returned. `file` is the name uploadName gave it.
   */
  writeUpload(projectId: string, file: string, offset: number, data: string, last: boolean): Promise<string | null>;
  /** Where an upload is on this PC, or null when it is not here. */
  uploadPath(projectId: string, file: string): Promise<string | null>;
  review(thread: Thread): Promise<Pick<ThreadReview, "diff" | "files">>;
  /** `push`: the repo is a clone of a cloud project's remote; the merged branch goes back up. */
  merge(thread: Thread, repoPath: string, push?: boolean): Promise<string>;
  pullRequest(thread: Thread): Promise<string>;
  /**
   * An uploaded file or a file under a thread's folder, for previews. Null when missing.
   * With `range`, only those bytes, and `size` is the whole file's (runners from before
   * ranges ignore it and send the whole file without `size`).
   */
  readFile(ref: FileRef, range?: ByteRange): Promise<FileData | null>;
  /** Subfolders of a folder, for choosing a project folder; null = starting places. */
  listFolders(path: string | null): Promise<FolderListing>;
  /** The OS's own folder dialog, on this PC's screen. Null when cancelled. */
  pickFolder(): Promise<string | null>;
  /** Asks the desktop app that started this runner to update itself now. */
  updateApp(): Promise<void>;
  /**
   * Looks for a newer Codex CLI now. A newer one downloads in the background and the runner
   * switches to it when no turn is running. Runners before desktop 0.1.17 do not know this call.
   */
  updateCodex(): Promise<CodexUpdateCheck>;
  /** The project's shared folder on this PC (made if missing) and the files in it. */
  sharedFolder(projectId: string): Promise<{ path: string; files: SharedFile[] }>;
  /** Writes one file of the shared folder, as the hub's copy has it, with that copy's change time. */
  writeShared(projectId: string, path: string, data: string, mtime: number): Promise<void>;
  /** Deletes files or folders of the shared folder (null: everything in it); how many files went. */
  deleteShared(projectId: string, paths: string[] | null): Promise<number>;
  /** Opens a sign-in's finishing address (http://localhost:…) on this PC, for a sign-in done on another device. */
  openLoopback(url: string): Promise<{ status: number; text: string }>;
  /** A pull request's state, checks and reviews, read with gh on this PC. */
  prStatus(url: string): Promise<PrStatus>;
  /** This PC's versions, disk and log, for the diagnostics screen. */
  diagnostics(): Promise<PcDiagnostics>;
}

export interface CodexUpdateCheck {
  /** The Codex this PC runs now. */
  running: string | null;
  /** The newest on npm; newer than `running` means it is on its way. */
  latest: string;
}

export interface PrStatus {
  state: "open" | "merged" | "closed";
  /** `key` changes when a check runs again, so a new failure is a new key. */
  checks: Array<{ key: string; name: string; done: boolean; failed: boolean; url?: string }>;
  notes: Array<{ key: string; kind: "review" | "comment"; author: string; state?: string; body: string }>;
}

/** A file in a project's shared folder; `path` is relative to it, with forward slashes. */
export interface SharedFile {
  path: string;
  size: number;
  mtime: number;
}

export interface ByteRange {
  offset: number;
  length: number;
}

export interface FileData {
  mime: string;
  /** Base64. */
  data: string;
  /** Size of the whole file, when `data` is the range asked for. */
  size?: number;
  /** When the file last changed, in ms; runners from before 0.1.11 leave it out. */
  mtime?: number;
}

export type FileRef =
  | { kind: "upload"; projectId: string; file: string }
  | { kind: "thread"; root: string; path: string }
  | { kind: "shared"; projectId: string; path: string };

const OPS = ["resolvePath", "threadFolder", "createWorktree", "syncRepo", "saveUploads", "writeUpload", "uploadPath", "review", "merge", "pullRequest", "readFile", "listFolders", "pickFolder", "updateApp", "updateCodex", "sharedFolder", "writeShared", "deleteShared", "openLoopback", "prStatus", "diagnostics"] as const;
type Op = (typeof OPS)[number];

/** A Host whose calls travel as `ade/<op>` requests with the arguments as an array. */
export function remoteHost(call: (method: string, params: unknown[]) => Promise<any>): Host {
  return Object.fromEntries(OPS.map((op) => [op, (...args: unknown[]) => call(`ade/${op}`, args)])) as unknown as Host;
}

/** Runner side of remoteHost: true if `method` was a host call. */
export function isHostCall(method: string): boolean {
  return method.startsWith("ade/") && (OPS as readonly string[]).includes(method.slice(4));
}

export function serveHost(host: Host, method: string, params: unknown): Promise<unknown> {
  const op = method.slice(4) as Op;
  if (!isHostCall(method) || !Array.isArray(params)) return Promise.reject(new Error(`unknown host call ${method}`));
  return (host[op] as (...a: unknown[]) => Promise<unknown>)(...params);
}

/** A sign-in's finishing address on the PC itself; anything else is refused. */
export function loopbackUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new Error("주소가 올바르지 않습니다. 브라우저 주소창의 주소를 통째로 붙여 넣어 주세요.");
  }
  if (u.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) throw new Error("http://localhost 로 시작하는 주소만 받습니다.");
  // Only a sign-in's answer (OAuth puts it in code= or error=), not any page of the PC's own servers.
  if (!u.searchParams.has("code") && !u.searchParams.has("error")) throw new Error("로그인 결과가 담긴 주소가 아닙니다 (code= 가 없습니다).");
  return u;
}

/** The name an upload is kept under: unique, and safe on any PC. */
export function uploadName(name: string, now = Date.now()): string {
  const safe = (name.split(/[\\/]/).pop() ?? "").replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-80) || "file";
  return `${now.toString(36)}-${crypto.randomUUID().slice(0, 6)}-${safe}`;
}
