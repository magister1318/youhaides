import { combineSignals, encode64, encodeText } from "./protocol.ts";

/** The SHA of Git's empty tree, which every repository resolves without storing it. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export class WriteBudget {
  private writes: number[];
  constructor(readonly hourly: number, readonly minutely: number, initial: number[] = [], private readonly save?: (writes: number[]) => void) {
    this.writes = initial.filter(Number.isFinite).sort((a, b) => a - b);
  }
  private prune(now: number) {
    this.writes = this.writes.filter((ts) => ts > now - 3_600_000);
  }
  delay(now = Date.now(), count = 1): number {
    this.prune(now);
    const minute = this.writes.filter((ts) => ts > now - 60_000);
    const hourIndex = this.writes.length + count - this.hourly - 1;
    const minuteIndex = minute.length + count - this.minutely - 1;
    return Math.max(0, (this.writes[hourIndex] ?? -Infinity) + 3_600_000 - now, (minute[minuteIndex] ?? -Infinity) + 60_000 - now);
  }
  take(now = Date.now()): boolean {
    if (this.delay(now)) return false;
    this.writes.push(now);
    this.save?.([...this.writes]);
    return true;
  }
  batching(now = Date.now()): number {
    this.prune(now);
    return this.writes.length >= this.hourly * 0.85 ? 60_000 : this.writes.length >= this.hourly * 0.65 ? 24_000 : 8_000;
  }
  slowBatching(streaming: boolean, now = Date.now()): number {
    this.prune(now);
    const minute = this.writes.filter((ts) => ts > now - 60_000).length;
    if (this.writes.length >= this.hourly * 0.65 || minute >= this.minutely * 0.65) return 10_000;
    return streaming ? 6000 : 8000;
  }
}

export class SignalError extends Error {
  constructor(readonly status: number, readonly retryAt = 0) { super("signal"); }
}

export function retryTime(response: Response, now = Date.now()): number {
  if (![403, 429].includes(response.status)) return 0;
  const value = response.headers.get("retry-after");
  const retry = value && (/^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value));
  if (retry && Number.isFinite(retry)) return Math.max(now + 1000, retry);
  const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
  if (response.headers.get("x-ratelimit-remaining") === "0" && reset > now) return reset + 1000;
  return response.status === 429 ? now + 60_000 : 0;
}

interface Ref { ref: string; object: { sha: string } }
interface Entry { path: string; sha: string; type: string; mode: string }
export interface RepoInfo {
  private: boolean;
  full_name: string;
  owner: { login: string };
  default_branch: string;
  archived?: boolean;
  permissions?: { push?: boolean };
}

export class SignalGitHub {
  token: string;
  retryAt = 0;
  private readonly path: string;
  private mutations = Promise.resolve();
  constructor(token: string, readonly repo: string, readonly budget: WriteBudget,
    private readonly fetcher: typeof fetch = fetch, private readonly signal?: AbortSignal) {
    this.token = token;
    this.path = `/repos/${repo}`;
  }

  request(path: string, method = "GET", data?: unknown, headers?: Record<string, string>): Promise<Response> {
    if (method === "GET") return this.perform(path, method, data, headers);
    // The PC's device mailboxes share one branch. Serialize its writes even when several offers arrive together.
    const request = this.mutations.then(() => this.perform(path, method, data, headers));
    this.mutations = request.then(() => {}, () => {});
    return request;
  }

  private async perform(path: string, method: string, data?: unknown, headers?: Record<string, string>): Promise<Response> {
    this.signal?.throwIfAborted();
    if (this.retryAt > Date.now()) throw new SignalError(429, this.retryAt);
    if (method !== "GET" && !this.budget.take()) throw new SignalError(429, Date.now() + this.budget.delay());
    const timeout = AbortSignal.timeout(12_000);
    const fetcher = this.fetcher;
    const result = await fetcher(`https://api.github.com${path}`, {
      method, redirect: "error", cache: "no-store",
      signal: this.signal ? combineSignals(timeout, this.signal) : timeout,
      headers: { authorization: `Bearer ${this.token}`, accept: "application/vnd.github+json",
        ...(data === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (result.ok || result.status === 304) return result;
    this.retryAt = retryTime(result);
    if (result.status === 403 && !this.retryAt) {
      const body = await result.clone().json().catch(() => null) as { message?: string } | null;
      if (/rate limit/i.test(body?.message ?? "")) this.retryAt = Date.now() + 60_000;
    }
    await result.body?.cancel().catch(() => {});
    throw new SignalError(result.status, this.retryAt);
  }

  async json<T>(path: string, method = "GET", data?: unknown): Promise<T> {
    return (await this.request(path, method, data)).json() as Promise<T>;
  }

  info(): Promise<RepoInfo> { return this.json(this.path); }

  async refs(prefix: string, etag?: string): Promise<{ refs: Ref[]; etag?: string } | undefined> {
    const path = prefix === "pc" ? "ref/heads/pc" : "matching-refs/heads/d-";
    try {
      const r = await this.request(`${this.path}/git/${path}`, "GET", undefined, etag ? { "if-none-match": etag } : undefined);
      if (r.status === 304) return;
      const refs = await r.json() as Ref | Ref[];
      return { refs: Array.isArray(refs) ? refs : [refs], etag: r.headers.get("etag") ?? undefined };
    } catch (error) {
      if (error instanceof SignalError && [404, 409].includes(error.status)) return { refs: [] };
      throw error;
    }
  }

  async get(file: string, ref: string): Promise<string | undefined> {
    try {
      const response = await this.request(this.contents(file, ref), "GET", undefined, { accept: "application/vnd.github.raw+json" });
      return response.text();
    } catch (error) {
      if (error instanceof SignalError && error.status === 404) return;
      throw error;
    }
  }

  private contents(file: string, ref?: string) {
    const path = file.split("/").map(encodeURIComponent).join("/");
    return `${this.path}/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`;
  }

  /** One creating request per normal write. The response contains the next file SHA. */
  async put(file: string, branch: string, contents: string, sha?: string): Promise<string> {
    const data = { message: "Update signal", branch, content: encode64(encodeText(contents)) };
    try {
      const result = await this.json<{ content: { sha: string } }>(this.contents(file), "PUT", { ...data, sha });
      return result.content.sha;
    } catch (error) {
      if (!(error instanceof SignalError) || ![409, 422].includes(error.status)) throw error;
      const current = await this.json<{ sha: string }>(this.contents(file, branch)).catch((e: unknown) => {
        if (e instanceof SignalError && e.status === 404) return undefined;
        throw e;
      });
      const result = await this.json<{ content: { sha: string } }>(this.contents(file), "PUT", { ...data, sha: current?.sha });
      return result.content.sha;
    }
  }

  async ensureBranch(branch: string, base: string): Promise<void> {
    try {
      await this.json(`${this.path}/git/ref/heads/${branch}`);
    } catch (error) {
      if (!(error instanceof SignalError) || error.status !== 404) throw error;
      try {
        await this.json(`${this.path}/git/refs`, "POST", { ref: `refs/heads/${branch}`, sha: base });
      } catch (created) {
        if (!(created instanceof SignalError) || created.status !== 422) throw created;
        await this.json(`${this.path}/git/ref/heads/${branch}`);
      }
    }
  }

  async emptyBase(defaultBranch: string): Promise<string> {
    const ref = `${this.path}/git/ref/heads/${encodeURIComponent(defaultBranch)}`;
    try { await this.json(ref); }
    catch (error) {
      if (!(error instanceof SignalError) || ![404, 409].includes(error.status)) throw error;
      await this.json(this.contents(".gitkeep"), "PUT", { message: "Initialize signal repository", content: "Cg==" });
    }
    // GitHub rejects creating a tree from an empty list, but accepts Git's well-known empty tree.
    const commit = await this.json<{ sha: string }>(`${this.path}/git/commits`, "POST", { message: "Initialize signal branches", tree: EMPTY_TREE, parents: [] });
    return commit.sha;
  }

  async removeBranch(branch: string): Promise<void> {
    try { await this.request(`${this.path}/git/refs/heads/${branch}`, "DELETE"); }
    catch (error) {
      if (!(error instanceof SignalError) || ![404, 422].includes(error.status)) throw error;
      // GitHub answers 422 for a branch that is already gone, and for other refusals: look.
      if (error.status === 422 && (await this.branchExists(branch))) throw error;
    }
  }

  private async branchExists(branch: string): Promise<boolean> {
    try { await this.json(`${this.path}/git/ref/heads/${branch}`); return true; }
    catch (error) {
      if (error instanceof SignalError && error.status === 404) return false;
      throw error;
    }
  }

  async collect(branch: string, live: (path: string) => boolean): Promise<void> {
    const git = `${this.path}/git`;
    const head = await this.json<Ref>(`${git}/ref/heads/${branch}`);
    const commit = await this.json<{ tree: { sha: string } }>(`${git}/commits/${head.object.sha}`);
    const listing = await this.json<{ truncated?: boolean; tree: Entry[] }>(`${git}/trees/${commit.tree.sha}?recursive=1`).catch((error: unknown) => {
      if (!(error instanceof SignalError) || error.status !== 404) throw error;
      return { tree: [], truncated: false };
    });
    const files = listing.tree.filter((entry) => entry.type === "blob");
    if (listing.truncated || files.length <= 200 || this.budget.delay(Date.now(), 3)) return;
    const kept = files.filter((entry) => live(entry.path)).map(({ path, sha, type, mode }) => ({ path, sha, type, mode }));
    const tree = kept.length ? (await this.json<{ sha: string }>(`${git}/trees`, "POST", { tree: kept })).sha : EMPTY_TREE;
    const replacement = await this.json<{ sha: string }>(`${git}/commits`, "POST", { tree, message: "Collect stale signals", parents: [] });
    const latest = await this.json<Ref>(`${git}/ref/heads/${branch}`);
    if (latest.object.sha === head.object.sha) await this.request(`${git}/refs/heads/${branch}`, "PATCH", { sha: replacement.sha, force: true });
  }
}
