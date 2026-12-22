import { t as translate } from "./i18n.ts";
import { execFile } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { PrStatus } from "./host.ts";
import type { Thread, ThreadReview } from "./types.ts";
import { git, gitAdd, gitList } from "./worktree.ts";

const exec = promisify(execFile);
const PATCH_LIMIT = 400_000;
/** Commits Youhaness makes must work on PCs without a git identity. */
const IDENTITY = ["-c", "user.name=Youhaness", "-c", "user.email=youhaness.invalid"];

/** Changes and files a thread produced, for the review tab. */
export async function reviewThread(thread: Thread): Promise<Pick<ThreadReview, "diff" | "files">> {
  if (thread.worktree) {
    const diff = await diffOf(thread);
    const files = diff.files.map((f) => fileEntry(thread, thread.worktree!.path, f.path)).filter((f) => f !== null);
    return { diff, files };
  }
  return { diff: null, files: listFiles(thread, thread.cwd) };
}

async function diffOf(thread: Thread): Promise<NonNullable<ThreadReview["diff"]>> {
  const wt = thread.worktree!;
  // Threads from before the base was recorded: diff against where the branch left its parent.
  let base = wt.base;
  for (const candidate of [wt.baseBranch, "main", "master"]) {
    if (base || !candidate) continue;
    base = await git(wt.path, "merge-base", "HEAD", candidate).catch(() => undefined);
  }
  base ??= "HEAD";
  // Untracked files count as changes too; --intent-to-add makes them show in the diff without staging content.
  const untracked = await gitList(wt.path, "ls-files", "-z", "--others", "--exclude-standard");
  if (untracked.length) await gitAdd(wt.path, untracked, "--intent-to-add");
  const files = changedFiles(
    await gitList(wt.path, "diff", "--numstat", "-z", base),
    await gitList(wt.path, "diff", "--name-status", "-z", base),
  );
  const { stdout: patch } = await exec("git", ["-C", wt.path, "-c", "core.quotePath=false", "diff", base], { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  const commits = (await git(wt.path, "log", "--format=%h %s", `${base}..HEAD`)).split("\n").filter(Boolean);
  const uncommitted = (await git(wt.path, "status", "--porcelain")).length > 0;
  const unpushed = await git(wt.path, "rev-list", "--count", "HEAD", "--not", "--remotes").then((n) => Number(n) > 0, () => undefined);
  return {
    branch: wt.branch,
    baseBranch: wt.baseBranch ?? null,
    files,
    patch: patch.slice(0, PATCH_LIMIT),
    truncated: patch.length > PATCH_LIMIT,
    commits,
    uncommitted,
    unpushed,
  };
}

/** The files of `git diff --numstat -z` with their `--name-status -z` letters; a renamed file goes by its new name. */
export function changedFiles(numstat: string[], names: string[]): NonNullable<ThreadReview["diff"]>["files"] {
  const status = new Map<string, string>();
  for (let i = 0; i < names.length;) {
    const letter = names[i++]!;
    if (/^[RC]/.test(letter)) i++; // the old name
    status.set(names[i++]!, letter);
  }
  const files: NonNullable<ThreadReview["diff"]>["files"] = [];
  for (let i = 0; i < numstat.length;) {
    const [added, removed, ...rest] = numstat[i++]!.split("\t");
    let path = rest.join("\t");
    // A rename leaves the name empty here; the old and new names follow.
    if (!path) { path = numstat[i + 1]!; i += 2; }
    files.push({ path, added: Number(added) || 0, removed: Number(removed) || 0, status: status.get(path) ?? "M" });
  }
  return files;
}

/**
 * Merges a code thread's branch into the branch it started from, in the project folder.
 * Uncommitted work in the thread is committed first. Refuses when the project folder has
 * local changes or is on another branch, and backs out on conflicts.
 * `push`: the folder is Youhaness's clone of a cloud project's remote. It is brought up to date
 * first and the merged branch is pushed back, so every PC sees the result.
 */
export async function mergeThread(thread: Thread, repoPath: string, push = false): Promise<string> {
  const wt = thread.worktree;
  if (!wt) throw new Error(translate("review.this_thread_has_no_git_worktree"));
  if ((await git(wt.path, "status", "--porcelain")).length) {
    await git(wt.path, "add", "-A");
    await git(wt.path, ...IDENTITY, "commit", "-m", `Youhaness: ${thread.title}`);
  }
  if (push && wt.baseBranch) {
    await git(repoPath, "fetch", "origin", wt.baseBranch);
    await git(repoPath, "checkout", "-q", "-B", wt.baseBranch, `origin/${wt.baseBranch}`);
  }
  const current = await git(repoPath, "rev-parse", "--abbrev-ref", "HEAD");
  if (wt.baseBranch && current !== wt.baseBranch) {
    throw new Error(translate("review.the_project_folder_is_on_branch_switch", { current, baseBranch: wt.baseBranch }));
  }
  if ((await git(repoPath, "status", "--porcelain", "--untracked-files=no")).length) {
    throw new Error(translate("review.the_project_folder_has_uncommitted_changes_resolve"));
  }
  try {
    // The person's own identity wins when set; Youhaness's only fills in when git has none.
    const named = await git(repoPath, "config", "user.email").then(Boolean, () => false);
    await git(repoPath, ...(named ? [] : IDENTITY), "merge", "--no-ff", "--no-edit", wt.branch);
  } catch (err) {
    const conflicted = (await git(repoPath, "diff", "--name-only", "--diff-filter=U").catch(() => "")).length > 0;
    await git(repoPath, "merge", "--abort").catch(() => {});
    if (conflicted) throw new Error(translate("review.the_merge_was_rolled_back_because_of", { value: firstLine(err) }));
    throw new Error(translate("review.could_not_merge", { value: errText(err) }));
  }
  if (push) {
    try {
      await git(repoPath, "push", "origin", current);
    } catch (err) {
      await git(repoPath, "reset", "-q", "--hard", `origin/${current}`).catch(() => {});
      throw new Error(translate("review.the_merge_was_rolled_back_because_the", { value: errText(err) }));
    }
    return translate("review.merged_into_and_pushed_to_the_remote", { branch: wt.branch, current });
  }
  return translate("review.merged_into", { branch: wt.branch, current });
}

/** Pushes the thread's branch and opens a pull request with gh, or returns a compare link. */
export async function createPullRequest(thread: Thread): Promise<string> {
  const wt = thread.worktree;
  if (!wt) throw new Error(translate("review.this_thread_has_no_git_worktree"));
  if ((await git(wt.path, "status", "--porcelain")).length) {
    await git(wt.path, "add", "-A");
    await git(wt.path, ...IDENTITY, "commit", "-m", `Youhaness: ${thread.title}`);
  }
  const remote = await git(wt.path, "remote", "get-url", "origin").catch(() => "");
  if (!remote) throw new Error(translate("review.a_pr_cant_be_created_without_an"));
  await git(wt.path, "push", "-u", "origin", wt.branch);
  try {
    const { stdout } = await exec("gh", ["pr", "create", "--draft", "--fill", "--head", wt.branch, ...(wt.baseBranch ? ["--base", wt.baseBranch] : [])], { cwd: wt.path, windowsHide: true });
    return translate("review.created_a_pr", { value: stdout.trim().split("\n").at(-1) });
  } catch {
    const web = remote.replace(/^git@([^:]+):/, "https://$1/").replace(/\.git$/, "");
    return translate("review.pushed_the_branch_create_the_pr_here", { web, value: wt.baseBranch ?? "main", branch: wt.branch });
  }
}

/** A pull request's checks, reviews and comments, read with gh (signed in on this PC). */
export async function pullRequestStatus(url: string): Promise<PrStatus> {
  if (!/^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/\d+$/.test(url)) throw new Error(translate("recovery.not_a_pr_url", { url }));
  const { stdout } = await exec("gh", ["pr", "view", url, "--json", "state,statusCheckRollup,reviews,comments"], { windowsHide: true, timeout: 60_000 });
  return parsePrStatus(JSON.parse(stdout));
}

export function parsePrStatus(raw: any): PrStatus {
  const state = String(raw.state ?? "").toLowerCase();
  const checks = (raw.statusCheckRollup ?? []).map((c: any) => {
    if (c.__typename === "StatusContext") {
      const s = String(c.state ?? "").toUpperCase();
      return { key: `status:${c.context}:${c.startedAt ?? c.createdAt ?? ""}`, name: String(c.context), done: s !== "PENDING" && s !== "EXPECTED", failed: s === "FAILURE" || s === "ERROR", url: c.targetUrl || undefined };
    }
    const conclusion = String(c.conclusion ?? "").toUpperCase();
    return {
      key: `check:${c.name}:${c.startedAt ?? ""}`,
      name: String(c.name ?? c.workflowName ?? "check"),
      done: String(c.status ?? "").toUpperCase() === "COMPLETED",
      failed: ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion),
      url: c.detailsUrl || undefined,
    };
  });
  const author = (x: any) => String(x?.author?.login ?? "someone");
  // GitHub leaves the association out for some bots; only a stated outsider is called one.
  const outsider = (x: any) => (["NONE", "CONTRIBUTOR", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR", "MANNEQUIN"].includes(String(x?.authorAssociation ?? "")) ? { outsider: true } : {});
  const notes = [
    ...(raw.reviews ?? []).map((r: any) => ({ key: `review:${r.id}`, kind: "review" as const, author: author(r), ...outsider(r), state: String(r.state ?? "").toLowerCase(), body: String(r.body ?? "") })),
    ...(raw.comments ?? []).map((c: any) => ({ key: `comment:${c.id}`, kind: "comment" as const, author: author(c), ...outsider(c), body: String(c.body ?? "") })),
  ];
  return { state: state === "merged" ? "merged" : state === "closed" ? "closed" : "open", checks, notes };
}

function listFiles(thread: Thread, root: string): ThreadReview["files"] {
  const out: ThreadReview["files"] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || out.length >= 200) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile()) {
        const f = fileEntry(thread, root, relative(root, full));
        if (f) out.push(f);
      }
    }
  };
  walk(root, 0);
  return out.sort((a, b) => b.mtime - a.mtime);
}

function fileEntry(thread: Thread, root: string, rel: string): ThreadReview["files"][number] | null {
  try {
    const st = statSync(join(root, rel));
    const urlPath = rel.split(sep).map(encodeURIComponent).join("/");
    return { path: rel, size: st.size, mtime: st.mtimeMs, url: `/thread-files/${thread.id}/${urlPath}` };
  } catch {
    return null; // deleted files have nothing to open
  }
}

/** git's own explanation (stderr) when there is one. */
const errText = (err: unknown) => ((err as { stderr?: string })?.stderr?.trim() || firstLine(err)).split("\n").slice(0, 3).join(" ");
const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "";
