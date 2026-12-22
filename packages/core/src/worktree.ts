import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", ["-C", cwd, ...args], { windowsHide: true });
  return stdout.trim();
}

/**
 * Entries of a git command run with `-z`: names exactly as they are. Without it git quotes and
 * escapes names that are not plain ASCII, and such a name matches no file.
 */
export async function gitList(cwd: string, ...args: string[]): Promise<string[]> {
  const { stdout } = await exec("git", ["-C", cwd, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return stdout.split("\0").slice(0, -1);
}

/** `git add` for any number of files, named literally. */
export async function gitAdd(cwd: string, paths: string[], ...flags: string[]): Promise<void> {
  const running = exec("git", ["-C", cwd, "--literal-pathspecs", "add", ...flags, "--pathspec-from-file=-", "--pathspec-file-nul"], { windowsHide: true });
  // git may stop reading early; its exit status says why.
  running.child.stdin!.on("error", () => {}).end(paths.join("\0"));
  await running;
}

export async function isGitRepo(path: string): Promise<boolean> {
  try {
    return (await git(path, "rev-parse", "--is-inside-work-tree")) === "true";
  } catch {
    return false;
  }
}

export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "task";
}

/**
 * Give a worker thread its own checkout so parallel threads never step on each other.
 * Returns null when the project folder is not a git repo (the thread then works in place).
 */
export async function createWorktree(
  repoPath: string,
  rootDir: string,
  threadId: string,
  title: string,
  from?: string,
): Promise<{ path: string; branch: string; base?: string; baseBranch?: string } | null> {
  if (!(await isGitRepo(repoPath))) return null;
  const short = threadId.slice(-6);
  const branch = `youhaness/${slugify(title)}-${short}`;
  const path = join(rootDir, `${slugify(title)}-${short}`);
  mkdirSync(dirname(path), { recursive: true });
  // An empty repo has no HEAD to branch from; use an orphan branch then.
  const hasHead = await git(repoPath, "rev-parse", "--verify", "HEAD").then(() => true, () => false);
  if (hasHead) await git(repoPath, "worktree", "add", "-b", branch, path, from || "HEAD");
  else await git(repoPath, "worktree", "add", "--orphan", "-b", branch, path);
  const base = hasHead ? await git(repoPath, "rev-parse", "HEAD") : undefined;
  const baseBranch = hasHead ? await git(repoPath, "rev-parse", "--abbrev-ref", "HEAD").catch(() => undefined) : undefined;
  return { path, branch, base, baseBranch: baseBranch && baseBranch !== "HEAD" ? baseBranch : undefined };
}

/**
 * A cloud project's repository on this PC, at `dir`: cloned the first time, then fetched and
 * reset to the remote's default branch, so threads start from what is on the remote now.
 * Only Youhaness uses this checkout; threads work in worktrees made from it.
 */
export async function syncRepo(url: string, dir: string): Promise<string> {
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dirname(dir), { recursive: true });
    await exec("git", ["clone", url, dir], { windowsHide: true, env: NO_PROMPT });
  } else {
    // The project may have moved to another repository.
    const current = await git(dir, "remote", "get-url", "origin").catch(() => "");
    if (current !== url) await git(dir, "remote", "set-url", "origin", url);
    await exec("git", ["-C", dir, "fetch", "--prune", "origin"], { windowsHide: true, env: NO_PROMPT });
    if (current !== url) await git(dir, "remote", "set-head", "origin", "-a").catch(() => "");
  }
  const head = await git(dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").catch(() => "");
  if (head) {
    const branch = head.replace(/^origin\//, "");
    await git(dir, "checkout", "-q", "-B", branch, head);
    await git(dir, "reset", "-q", "--hard", head);
  }
  return dir;
}

/** Git asks for a password in a terminal nobody sees; fail instead (the credential manager still works). */
const NO_PROMPT = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
