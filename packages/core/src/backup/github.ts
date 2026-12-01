import { setTimeout as delay } from "node:timers/promises";
import { t } from "../i18n.ts";
import { gitBlobSha, manifestPath, readManifest, type BackupTree, type Manifest } from "./format.ts";

export class GitHubError extends Error {
  constructor(readonly status: number, readonly retryAt?: number) {
    super(retryAt ? t("backup.rate_limit") : t("backup.github_error", { status }));
  }
}

function retryTime(response: Response): number | undefined {
  if (response.status !== 429 && response.status !== 403) return;
  const now = Date.now();
  const wait = response.headers.get("retry-after");
  if (wait !== null) {
    const timestamp = /^\d+$/.test(wait) ? now + Number(wait) * 1000 : Date.parse(wait);
    if (Number.isFinite(timestamp)) return Math.max(now + 1000, timestamp);
  }
  if (response.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
    if (reset > now) return reset + 1000;
  }
  if (response.status === 429) return now + 60_000;
}

interface Repo {
  private: boolean;
  default_branch: string;
  owner: { login: string };
}
interface TreeItem { path: string; sha: string; size?: number; type: string; mode: string }
interface Head {
  commit: string;
  tree: string;
  files: Map<string, TreeItem>;
}

export function changedBlobs(tree: BackupTree, current: ReadonlyMap<string, string>): Array<{ path: string; sha: string; bytes: Buffer }> {
  return [...tree].flatMap(([path, bytes]) => {
    const sha = gitBlobSha(bytes);
    return current.get(path) === sha ? [] : [{ path, sha, bytes }];
  });
}

export function validateRepoName(value: unknown): string {
  if (typeof value !== "string" || !/^[\w.-]{1,100}$/.test(value) || value === "." || value === ".." || /\.git$/i.test(value)) throw new Error(t("backup.repo_name"));
  return value;
}

export class GitHub {
  constructor(private readonly credential: string, private readonly fetcher: typeof fetch = fetch, private readonly signal?: AbortSignal) {}

  private async request<T>(path: string, method = "GET", data?: unknown, beforeWrite?: () => Promise<void>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      this.signal?.throwIfAborted();
      await beforeWrite?.();
      let response: Response;
      try {
        response = await this.fetcher(`https://api.github.com${path}`, {
          method, redirect: "error", signal: this.signal ? AbortSignal.any([this.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
          headers: {
            authorization: `Bearer ${this.credential}`, accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            ...(data === undefined ? {} : { "content-type": "application/json" }),
          },
          body: data === undefined ? undefined : JSON.stringify(data),
        });
        if (response.ok) return await response.json() as T;
      } catch {
        this.signal?.throwIfAborted();
        if (attempt >= 2) throw new Error(t("backup.network"));
        await delay(500 * 2 ** attempt, undefined, { signal: this.signal });
        continue;
      }
      const retryAt = retryTime(response);
      await response.body?.cancel().catch(() => {});
      const wait = retryAt ? retryAt - Date.now() : 500 * 2 ** attempt;
      if (attempt < 2 && (retryAt || response.status >= 500) && wait <= 15_000) {
        await delay(Math.max(0, wait), undefined, { signal: this.signal });
        continue;
      }
      throw new GitHubError(response.status, retryAt);
    }
  }

  async account(): Promise<string> {
    const { login } = await this.request<{ login: string }>("/user");
    if (!/^[a-z0-9-]{1,100}$/i.test(login)) throw new Error(t("backup.oauth_failed"));
    return login;
  }

  private async privateRepo(owner: string, repo: string, create = false): Promise<Repo> {
    const path = this.repoPath(owner, repo);
    let info: Repo;
    try {
      info = await this.request<Repo>(path);
    } catch (error) {
      if (!create || !(error instanceof GitHubError) || error.status !== 404) throw error;
      try {
        await this.request("/user/repos", "POST", { name: repo, private: true, auto_init: true, description: "Youhaness backup (private)" });
      } catch (creationError) {
        if (!(creationError instanceof GitHubError) || creationError.status !== 422) throw creationError;
      }
      info = await this.request<Repo>(path);
    }
    if (info.private !== true || info.owner?.login?.toLowerCase() !== owner.toLowerCase()) throw new Error(t("backup.public_repo"));
    return info;
  }

  private repoPath(owner: string, repo: string): string {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(validateRepoName(repo))}`;
  }

  private async ref(path: string, branch: string): Promise<string> {
    const result = await this.request<{ object: { sha: string } }>(`${path}/git/ref/heads/${branch}`);
    return result.object.sha;
  }

  private async head(path: string, branch: string): Promise<Head> {
    const commit = await this.ref(path, branch);
    const info = await this.request<{ tree: { sha: string } }>(`${path}/git/commits/${encodeURIComponent(commit)}`);
    const tree = info.tree.sha;
    const listing = await this.request<{ truncated?: boolean; tree: TreeItem[] }>(`${path}/git/trees/${encodeURIComponent(tree)}?recursive=1`);
    if (listing.truncated) throw new Error(t("backup.too_large"));
    return { commit, tree, files: new Map(listing.tree.map((file) => [file.path, file])) };
  }

  private async blob(path: string, item: TreeItem | undefined): Promise<Buffer> {
    if (!item || item.type !== "blob" || item.mode !== "100644") throw new Error(t("backup.invalid"));
    const value = await this.request<{ content: string; encoding: string }>(`${path}/git/blobs/${encodeURIComponent(item.sha)}`);
    if (value.encoding !== "base64" || typeof value.content !== "string") throw new Error(t("backup.invalid"));
    const bytes = Buffer.from(value.content, "base64");
    if (gitBlobSha(bytes) !== item.sha) throw new Error(t("backup.invalid"));
    return bytes;
  }

  async preview(owner: string, repo: string): Promise<{ revision: string; manifest: Manifest }> {
    const info = await this.privateRepo(owner, repo);
    const path = this.repoPath(owner, repo);
    const head = await this.head(path, branchPath(info.default_branch));
    const item = head.files.get(manifestPath);
    if (!item) throw new Error(t("backup.no_backup"));
    return { revision: head.commit, manifest: readManifest(await this.blob(path, item)) };
  }

  async readBackup(owner: string, repo: string, revision: string): Promise<BackupTree> {
    const info = await this.privateRepo(owner, repo);
    const path = this.repoPath(owner, repo);
    const head = await this.head(path, branchPath(info.default_branch));
    if (head.commit !== revision) throw new Error(t("backup.changed"));
    const bytes = await this.blob(path, head.files.get(manifestPath));
    const manifest = readManifest(bytes);
    const result: BackupTree = new Map([[manifestPath, bytes]]);
    for (const [name, file] of Object.entries(manifest.files)) {
      const entry = head.files.get(name);
      if (!entry || entry.sha !== file.sha || (entry.size !== undefined && entry.size !== file.size)) throw new Error(t("backup.invalid"));
      result.set(name, await this.blob(path, entry));
    }
    return result;
  }

  async writeBackup(owner: string, repo: string, backup: BackupTree): Promise<{ changed: boolean; createdAt: string }> {
    const path = this.repoPath(owner, repo);
    const manifest = readManifest(backup.get(manifestPath));
    const uploaded = new Set<string>();
    const write = <T>(branch: string, suffix: string, data: unknown, method = "POST"): Promise<T> => this.request<T>(`${path}/git/${suffix}`, method, data, async () => {
      const info = await this.privateRepo(owner, repo);
      if (branchPath(info.default_branch) !== branch) throw new Error(t("backup.changed"));
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const info = await this.privateRepo(owner, repo, true);
      const branch = branchPath(info.default_branch);
      const head = await this.head(path, branch);
      const formerItem = head.files.get(manifestPath);
      const former = formerItem ? readManifest(await this.blob(path, formerItem)) : undefined;
      const known = new Map([...head.files].filter(([, item]) => item.type === "blob" && item.mode === "100644").map(([name, item]) => [name, item.sha]));
      const missing = Object.keys(former?.files ?? {}).filter((name) => !backup.has(name) && head.files.has(name));
      const changed = changedBlobs(backup, known);
      if (former && !missing.length && !changed.some((file) => file.path !== manifestPath)
        && former.pcLabel === manifest.pcLabel && former.appVersion === manifest.appVersion
        && JSON.stringify(former.skippedFiles) === JSON.stringify(manifest.skippedFiles)) return { changed: false, createdAt: former.createdAt };

      const remoteShas = new Set(known.values());
      for (const { sha, bytes } of changed) {
        if (remoteShas.has(sha) || uploaded.has(sha)) continue;
        const result = await write<{ sha: string }>(branch, "blobs", { content: bytes.toString("base64"), encoding: "base64" });
        if (result.sha !== sha) throw new Error(t("backup.invalid"));
        uploaded.add(sha);
      }
      const entries = [
        ...changed.map(({ path: name, sha }) => ({ path: name, sha, mode: "100644", type: "blob" })),
        ...missing.map((name) => ({ path: name, sha: null, mode: "100644", type: "blob" })),
      ];
      const tree = await write<{ sha: string }>(branch, "trees", { base_tree: head.tree, tree: entries });
      if (await this.ref(path, branch) !== head.commit) continue;
      const commit = await write<{ sha: string }>(branch, "commits", {
        message: `Backup ${manifest.createdAt} from ${manifest.pcLabel}`, tree: tree.sha, parents: [head.commit],
      });
      if (await this.ref(path, branch) !== head.commit) continue;
      try {
        await write(branch, `refs/heads/${branch}`, { sha: commit.sha, force: false }, "PATCH");
        return { changed: true, createdAt: manifest.createdAt };
      } catch (error) {
        const actual = await this.ref(path, branch);
        if (actual === commit.sha) return { changed: true, createdAt: manifest.createdAt };
        if (actual === head.commit) throw error;
      }
    }
    throw new Error(t("backup.changed"));
  }
}

const branchPath = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");
