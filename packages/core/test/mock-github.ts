import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export const mockAccount = "phone-fixture";
export const mockGhToken = "mock_github_cli_fixture_credential";
const accessToken = (revision: number) => `mock_github_app_fixture_token_${revision}`;
const sha = (input: string | Buffer) => createHash("sha1").update(input).digest("hex");
const repoPath = `/repos/${mockAccount}/youhaness-signal`;
type BlobEntry = { path: string; mode: string; type: string; sha: string };
type Commit = { tree: { sha: string }; files: Map<string, BlobEntry> };

export async function startMockGitHub(options: { exists?: boolean; private?: boolean; installed?: boolean; expiring?: boolean } = {}) {
  const branches = new Map<string, string>();
  const commits = new Map<string, Commit>();
  const blobs = new Map<string, Buffer>();
  // Like GitHub: Git's empty tree always resolves, but an empty list cannot create a tree.
  const trees = new Map<string, BlobEntry[]>([["4b825dc642cb6eb9a060e54bf8d69288fbee4904", []]]);
  const writes: { branch: string; path: string; text: string }[] = [];
  let exists = options.exists ?? false;
  let isPrivate = options.private ?? true;
  let selection = options.installed === false ? [] : [`${mockAccount}/youhaness-signal`];
  let revision = 1;
  let version = 0;
  let notModified = 0;
  let allRepositories = false;
  let rateLimit = 0;
  let deleteStatus = 0;
  let pending = 0;
  const repo = () => ({ private: isPrivate, owner: { login: mockAccount }, full_name: `${mockAccount}/youhaness-signal`, default_branch: "main", permissions: { push: true } });
  const tree = (entries: BlobEntry[]) => {
    const id = sha(JSON.stringify(entries));
    trees.set(id, entries);
    return id;
  };
  const commit = (treeSha: string, parents: string[]) => {
    const id = sha(JSON.stringify([treeSha, parents, ++version]));
    commits.set(id, { tree: { sha: treeSha }, files: new Map(trees.get(treeSha)?.map((entry) => [entry.path, entry])) });
    return id;
  };
  const ref = (name: string, value: string) => ({ ref: `refs/heads/${name}`, object: { sha: value } });
  const server = createServer((req, res) => { void handle(req, res).catch(() => res.writeHead(500).end()); });
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-methods", "GET, PUT, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("access-control-allow-headers", "authorization, content-type, if-none-match, cache-control, pragma");
    res.setHeader("access-control-expose-headers", "etag, retry-after, x-ratelimit-reset, x-ratelimit-remaining");
    const out = (status: number, data: unknown = {}) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (req.method === "OPTIONS") { res.writeHead(204).end(); return; }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString();
    if (path === "/login/device/code" && req.method === "POST") {
      const params = new URLSearchParams(text);
      if (!params.get("client_id") || params.has("scope") || params.has("client_secret")) { out(400); return; }
      out(200, { device_code: "fixture-device-code", user_code: "TEST-4321", expires_in: 900, interval: 5 });
      return;
    }
    if (path === "/login/oauth/access_token" && req.method === "POST") {
      const params = new URLSearchParams(text);
      if (!params.get("client_id") || params.has("client_secret")) { out(400); return; }
      if (params.get("grant_type") === "refresh_token") {
        if (params.get("refresh_token") !== `mock_github_fixture_refresh_${revision}`) { out(200, { error: "bad_refresh_token" }); return; }
        revision++;
      } else if (params.get("device_code") !== "fixture-device-code") { out(400); return; }
      if (pending-- > 0) { out(200, { error: "authorization_pending" }); return; }
      out(200, { access_token: accessToken(revision), ...(options.expiring ? { expires_in: 3600, refresh_token: `mock_github_fixture_refresh_${revision}` } : {}) });
      return;
    }
    const authorization = req.headers.authorization;
    const cli = authorization === `Bearer ${mockGhToken}`;
    if (!cli && authorization !== `Bearer ${accessToken(revision)}`) { out(401); return; }
    if (rateLimit) { res.setHeader("retry-after", String(rateLimit)); rateLimit = 0; out(429); return; }
    if (path === "/user") { out(200, { login: mockAccount }); return; }
    if (path === "/user/installations" && !cli) {
      out(200, { total_count: selection.length ? 1 : 0, installations: selection.length ? [{
        id: 1, repository_selection: allRepositories ? "all" : "selected", permissions: { contents: "write", metadata: "read" },
      }] : [] }); return;
    }
    if (path === "/user/installations/1/repositories" && !cli) {
      out(200, { total_count: selection.length, repositories: selection.map((full_name) => ({ ...repo(), full_name })) }); return;
    }
    const body = text ? JSON.parse(text) : {};
    if (path === "/user/repos" && req.method === "POST" && cli) {
      if (exists) { out(422); return; }
      exists = body.name === "youhaness-signal";
      isPrivate = body.private === true;
      out(201, repo()); return;
    }
    if (!exists || (!cli && !selection.includes(repo().full_name)) || !path.startsWith(repoPath)) { out(404); return; }
    if (path === repoPath) { out(200, repo()); return; }
    const action = path.slice(repoPath.length);
    const etagReply = (value: unknown) => {
      const etag = `"${sha(JSON.stringify(value))}"`;
      res.setHeader("etag", etag);
      if (req.headers["if-none-match"] === etag) { notModified++; res.writeHead(304).end(); }
      else out(200, value);
    };
    if (action === "/git/matching-refs/heads/d-") {
      etagReply([...branches].filter(([name]) => name.startsWith("d-")).map(([name, value]) => ref(name, value)));
      return;
    }
    const one = /^\/git\/refs?\/heads\/(.+)$/.exec(action)?.[1];
    if (one && req.method === "GET") {
      const head = branches.get(one);
      if (head) etagReply(ref(one, head)); else out(404);
      return;
    }
    if (action === "/git/refs" && req.method === "POST") {
      const name = body.ref?.replace(/^refs\/heads\//, "");
      if (!branches.size || branches.has(name) || !commits.has(body.sha)) { out(422); return; }
      branches.set(name, body.sha); out(201, ref(name, body.sha)); return;
    }
    if (one && req.method === "PATCH") {
      if (!branches.has(one) || !commits.has(body.sha) || body.force !== true) { out(422); return; }
      branches.set(one, body.sha); out(200, ref(one, body.sha)); return;
    }
    if (one && req.method === "DELETE") {
      // GitHub's answer for a branch that is already gone is 422, not 404.
      if (deleteStatus) { out(deleteStatus); return; }
      if (branches.delete(one)) res.writeHead(204).end(); else out(422, { message: "Reference does not exist" });
      return;
    }
    if (action === "/git/trees" && req.method === "POST") {
      if (!Array.isArray(body.tree) || !body.tree.length) { out(422, { message: "Invalid tree info" }); return; }
      out(201, { sha: tree(body.tree) }); return;
    }
    if (action === "/git/commits" && req.method === "POST") {
      if (!trees.has(body.tree)) { out(422); return; }
      out(201, { sha: commit(body.tree, body.parents ?? []) }); return;
    }
    if (action.startsWith("/git/trees/")) {
      const entries = trees.get(action.split("/").at(-1)!);
      out(entries ? 200 : 404, { tree: entries }); return;
    }
    if (action.startsWith("/git/commits/")) {
      const value = commits.get(action.split("/").at(-1)!);
      out(value ? 200 : 404, { tree: value?.tree }); return;
    }
    if (!action.startsWith("/contents/")) { out(404); return; }
    const file = decodeURIComponent(action.slice("/contents/".length));
    const name = url.searchParams.get("ref") ?? body.branch ?? "main";
    const head = branches.get(name) ?? name;
    const files = commits.get(head)?.files;
    const former = files?.get(file)?.sha;
    if (req.method === "GET") {
      const bytes = former && blobs.get(former);
      if (!bytes) { out(404); return; }
      if (String(req.headers.accept).includes("raw+json")) { res.writeHead(200).end(bytes); return; }
      out(200, { sha: former, content: bytes.toString("base64"), encoding: "base64" }); return;
    }
    if (req.method === "PUT") {
      if ((name !== "main" && !files) || former !== body.sha || typeof body.content !== "string") { out(409); return; }
      const bytes = Buffer.from(body.content, "base64");
      const id = sha(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]));
      blobs.set(id, bytes);
      const next = new Map(files);
      next.set(file, { path: file, mode: "100644", type: "blob", sha: id });
      const value = commit(tree([...next.values()]), files ? [head] : []);
      branches.set(name, value);
      writes.push({ branch: name, path: file, text: bytes.toString() });
      out(former ? 200 : 201, { content: { sha: id }, commit: { sha: value } }); return;
    }
    out(404);
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock GitHub port");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin, branches, writes,
    token: () => accessToken(revision),
    conditionalHits: () => notModified,
    setVisibility(value: boolean) { isPrivate = value; },
    setInstallation(repos: string[], all = false) { selection = repos; allRepositories = all; },
    throttle(seconds: number) { rateLimit = seconds; },
    failDeletes(status: number) { deleteStatus = status; },
    waitForAuthorization(polls: number) { pending = polls; },
    fetcher: ((input, init) => fetch(new URL(new URL(String(input)).pathname + new URL(String(input)).search, origin), init)) as typeof fetch,
    stop: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
