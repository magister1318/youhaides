import { execFile } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statfsSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { basename, dirname, join, normalize, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { loopbackUrl, uploadName, type ByteRange, type CodexUpdateCheck, type FileData, type FileRef, type Host, type PrStatus, type SharedFile } from "./host.ts";
import { mimeOf } from "./mime.ts";
import { createPullRequest, mergeThread, pullRequestStatus, reviewThread } from "./review.ts";
import type { Attachment, FolderListing, PcDiagnostics, Thread, Upload } from "./types.ts";
import { listFolders, pickFolder } from "./folders.ts";
import { createWorktree, syncRepo } from "./worktree.ts";

/** Whole files larger than this are not sent through the hub; larger ones go in ranges. */
const READ_LIMIT = 20 * 1024 * 1024;
/** A shared folder lists at most this many files. */
const SHARED_FILES = 500;
/** The most one range read sends. */
export const RANGE_LIMIT = 8 * 1024 * 1024;

/** Host work done in this process, on this PC, under `dataDir`. */
export class LocalHost implements Host {
  constructor(readonly dataDir: string) {}

  async resolvePath(path: string): Promise<string> {
    return resolve(path);
  }

  async threadFolder(projectId: string, threadId: string): Promise<string> {
    const dir = join(this.dataDir, "projects", projectId, "threads", threadId);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  createWorktree(repoPath: string, projectId: string, threadId: string, title: string, from?: string): Promise<Thread["worktree"]> {
    return createWorktree(repoPath, join(this.dataDir, "worktrees", projectId), threadId, title, from);
  }

  syncRepo(projectId: string, url: string): Promise<string> {
    if (!/^[\w-]+$/.test(projectId)) throw new Error("bad project id");
    return syncRepo(url, join(this.dataDir, "repos", projectId));
  }

  /** Writes uploaded files into the project's data folder, where Codex can read them. */
  async saveUploads(projectId: string, uploads: Upload[]): Promise<Attachment[]> {
    if (!uploads.length) return [];
    const dir = this.uploadsDir(projectId);
    mkdirSync(dir, { recursive: true });
    return uploads.map((u) => {
      const file = uploadName(u.name);
      const buf = Buffer.from(u.data, "base64");
      writeFileSync(join(dir, file), buf);
      return { name: u.name, mime: u.mime, size: buf.length, path: join(dir, file), url: `/files/${projectId}/${encodeURIComponent(file)}` };
    });
  }

  async writeUpload(projectId: string, file: string, offset: number, data: string, last: boolean): Promise<string | null> {
    const dir = this.uploadsDir(projectId);
    if (basename(file) !== file || file.startsWith(".")) throw new Error("bad file name");
    mkdirSync(dir, { recursive: true });
    const part = join(dir, `.${file}.part`);
    const fd = openSync(part, offset === 0 ? "w" : "r+");
    try {
      const buf = Buffer.from(data, "base64");
      writeSync(fd, buf, 0, buf.length, offset);
    } finally {
      closeSync(fd);
    }
    if (!last) return null;
    renameSync(part, join(dir, file));
    return join(dir, file);
  }

  async uploadPath(projectId: string, file: string): Promise<string | null> {
    return this.filePath({ kind: "upload", projectId, file });
  }

  review(thread: Thread) {
    return reviewThread(thread);
  }

  merge(thread: Thread, repoPath: string, push?: boolean): Promise<string> {
    return mergeThread(thread, repoPath, push);
  }

  pullRequest(thread: Thread): Promise<string> {
    return createPullRequest(thread);
  }

  prStatus(url: string): Promise<PrStatus> {
    return pullRequestStatus(url);
  }

  async diagnostics(): Promise<PcDiagnostics> {
    const run = (cmd: string, args: string[]) =>
      exec(cmd, args, { windowsHide: true, timeout: 15_000 }).then(
        (r) => `${r.stdout}${r.stderr}`.trim(),
        (err: { stdout?: string; stderr?: string; code?: unknown }) => (err.code === "ENOENT" ? null : `${err.stdout ?? ""}${err.stderr ?? ""}`.trim() || null),
      );
    const [git, gh] = await Promise.all([run("git", ["--version"]), run("gh", ["--version"])]);
    const ghAuth = gh ? await run("gh", ["auth", "status"]) : null;
    let diskFreeMb: number | null = null;
    try {
      const st = statfsSync(this.dataDir);
      diskFreeMb = Math.round((st.bavail * st.bsize) / 1048576);
    } catch {}
    const logFile = join(this.dataDir, "desktop.log");
    let log = "";
    try {
      log = readFileSync(logFile, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/).slice(-300).join("\n");
    } catch {}
    return {
      os: `${platform()} ${release()} ${arch()}`,
      node: process.version,
      nodeSource: process.env.ADE_NODE_SOURCE === "bundled" ? "bundled" : "system",
      nodePath: process.execPath,
      dataDir: this.dataDir,
      diskFreeMb,
      git: git?.split("\n")[0] ?? null,
      gh: gh?.split("\n")[0] ?? null,
      ghAuth: ghAuth ? redactTokens(ghAuth) : null,
      log: redactTokens(log),
      logFile: log ? logFile : null,
    };
  }

  async readFile(ref: FileRef, range?: ByteRange): Promise<FileData | null> {
    const file = this.filePath(ref);
    if (!file) return null;
    const mime = mimeOf(file, ref.kind !== "upload" ? "text/plain; charset=utf-8" : undefined);
    const { size, mtimeMs } = statSync(file);
    const mtime = Math.round(mtimeMs);
    if (range) {
      const offset = Math.max(0, Math.min(range.offset, size));
      const buf = Buffer.alloc(Math.max(0, Math.min(range.length, RANGE_LIMIT, size - offset)));
      const fd = openSync(file, "r");
      try {
        readSync(fd, buf, 0, buf.length, offset);
      } finally {
        closeSync(fd);
      }
      return { mime, data: buf.toString("base64"), size, mtime };
    }
    if (size > READ_LIMIT) throw new Error("파일이 너무 커서 미리 볼 수 없습니다.");
    return { mime, data: readFileSync(file).toString("base64"), mtime };
  }

  async listFolders(path: string | null): Promise<FolderListing> {
    return listFolders(path);
  }

  pickFolder(): Promise<string | null> {
    return pickFolder();
  }

  async openLoopback(url: string): Promise<{ status: number; text: string }> {
    const u = loopbackUrl(url);
    const res = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(15_000) });
    return { status: res.status, text: (await res.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 300) };
  }

  /** The desktop app reads the runner's output; this line asks it to download and install the update. */
  /** Set by the runner when it manages this PC's Codex. */
  codexUpdate?: () => Promise<CodexUpdateCheck>;

  async updateCodex(): Promise<CodexUpdateCheck> {
    if (!this.codexUpdate) throw new Error("이 PC의 Codex는 ADE가 관리하지 않습니다 (직접 지정한 Codex이거나 시험용 실행).");
    return this.codexUpdate();
  }

  async updateApp(): Promise<void> {
    if (!process.env.ADE_APP_VERSION) throw new Error("이 PC는 ADE 데스크톱 앱이 아니라 직접 실행한 러너라서 여기서 업데이트할 수 없습니다.");
    console.log("@@ade-update");
  }

  async sharedFolder(projectId: string): Promise<{ path: string; files: SharedFile[] }> {
    const root = this.sharedDir(projectId);
    mkdirSync(root, { recursive: true });
    const files: SharedFile[] = [];
    const walk = (dir: string, rel: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (files.length >= SHARED_FILES || e.name.startsWith(".")) continue;
        const path = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(join(dir, e.name), path);
        else if (e.isFile()) {
          const st = statSync(join(dir, e.name));
          files.push({ path, size: st.size, mtime: Math.round(st.mtimeMs) });
        }
      }
    };
    walk(root, "");
    return { path: root, files };
  }

  async writeShared(projectId: string, path: string, data: string, mtime: number): Promise<void> {
    const root = this.sharedDir(projectId);
    const file = normalize(join(root, ...path.split("/")));
    if (!file.startsWith(root + sep)) throw new Error("bad path");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(data, "base64"));
    utimesSync(file, new Date(), new Date(mtime));
  }

  async deleteShared(projectId: string, paths: string[] | null): Promise<number> {
    const root = this.sharedDir(projectId);
    if (!existsSync(root)) return 0;
    const count = (p: string): number => {
      const st = statSync(p);
      return st.isDirectory() ? readdirSync(p).reduce((n, e) => n + count(join(p, e)), 0) : 1;
    };
    const targets = paths === null ? readdirSync(root).map((e) => join(root, e)) : paths.map((p) => normalize(join(root, ...p.split("/"))));
    let n = 0;
    for (const t of targets) {
      if (!t.startsWith(root + sep) || !existsSync(t)) continue;
      n += count(t);
      rmSync(t, { recursive: true, force: true });
      // Folders left empty by the delete go too.
      for (let dir = dirname(t); dir.startsWith(root + sep) && existsSync(dir) && !readdirSync(dir).length; dir = dirname(dir)) rmSync(dir, { recursive: true });
    }
    return n;
  }

  /** The file a ref names, if it exists and stays inside its folder. */
  filePath(ref: FileRef): string | null {
    const root = normalize(ref.kind === "upload" ? this.uploadsDir(ref.projectId) : ref.kind === "shared" ? this.sharedDir(ref.projectId) : ref.root);
    const file = normalize(join(root, ...(ref.kind === "upload" ? [ref.file] : ref.path.split("/"))));
    if (!file.startsWith(root + sep) || !existsSync(file) || statSync(file).isDirectory()) return null;
    return file;
  }

  private sharedDir(projectId: string): string {
    if (!/^[\w-]+$/.test(projectId)) throw new Error("bad project id");
    return normalize(join(this.dataDir, "projects", projectId, "shared"));
  }

  private uploadsDir(projectId: string): string {
    if (!/^[\w-]+$/.test(projectId)) throw new Error("bad project id");
    return join(this.dataDir, "projects", projectId, "uploads");
  }
}

const exec = promisify(execFile);

/** Logs go to other people; take out anything that looks like a token or key. */
export function redactTokens(text: string): string {
  return text
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|ey[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+)/g, "[가림]")
    .replace(/((?:token|secret|password|key)["']?\s*[:=]\s*["']?)[^\s"',]{8,}/gi, "$1[가림]");
}
