import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "../../core/src/codex/appServer.ts";
import { CodexClient } from "../../core/src/codex/client.ts";
import { JsonRpcPeer } from "../../core/src/codex/rpc.ts";
import { UPLOAD_CHUNK, type FileStore } from "../../core/src/files.ts";
import { remoteHost } from "../../core/src/host.ts";
import { LocalHost } from "../../core/src/host-local.ts";
import { memoryIndex, type Memory } from "../../core/src/memory.ts";
import { Orchestrator } from "../../core/src/orchestrator.ts";
import { Store } from "../../core/src/store.ts";
import { bridge } from "../src/runner.ts";

/** Cloud projects: no folder, threads on whichever PC is on, output kept by the hub. */
const here = dirname(fileURLToPath(import.meta.url));
let dir: string;
let orch: Orchestrator;
const pcs: Array<{ server: CodexAppServer; client: CodexClient; host: ReturnType<typeof remoteHost> }> = [];
const files = new Map<string, { mime: string; data: string; mtime: number }>();

const store: FileStore = {
  put: (k, f) => void files.set(k, f),
  get: (k, range) => {
    const f = files.get(k);
    if (!f || !range) return f ?? null;
    const bytes = Buffer.from(f.data, "base64");
    return { ...f, data: bytes.subarray(range.offset, range.offset + range.length).toString("base64"), size: bytes.length };
  },
  write: (k, mime, offset, bytes) => {
    const before = offset ? Buffer.from(files.get(k)?.data ?? "", "base64").subarray(0, offset) : Buffer.alloc(0);
    files.set(k, { mime, data: Buffer.concat([before, bytes]).toString("base64"), mtime: Date.now() });
  },
  list: (p) => [...files].filter(([k]) => k.startsWith(p)).map(([k, f]) => ({ path: k.slice(p.length), size: Buffer.from(f.data, "base64").length, mtime: f.mtime })),
  remove: (p) => [...files.keys()].filter((k) => k.startsWith(p)).forEach((k) => files.delete(k)),
  removeOne: (k) => void files.delete(k),
};

class MapMemory implements Memory {
  files = new Map<string, string>();
  list = () => [...this.files].map(([name, c]) => ({ name, description: c.split("\n")[0]! }));
  read = (n: string) => this.files.get(n) ?? null;
  write = (n: string, c: string) => void this.files.set(n, c);
  delete = (n: string) => void this.files.delete(n);
  index = () => memoryIndex(this.list());
}

function pair(): [JsonRpcPeer, JsonRpcPeer] {
  let a!: JsonRpcPeer, b!: JsonRpcPeer;
  a = new JsonRpcPeer((m) => setImmediate(() => b.receive(JSON.parse(JSON.stringify(m)))));
  b = new JsonRpcPeer((m) => setImmediate(() => a.receive(JSON.parse(JSON.stringify(m)))));
  return [a, b];
}

async function startPc(id: string, name: string) {
  const server = new CodexAppServer({ command: [process.execPath, "--import", "tsx", join(here, "../../core/test/mock-app-server.ts")] });
  await server.start();
  const [hubPeer, runnerPeer] = pair();
  bridge(runnerPeer, server, new LocalHost(join(dir, id)));
  const client = new CodexClient();
  client.attach(hubPeer, server.version);
  const host = remoteHost((m, p) => hubPeer.request(m, p));
  pcs.push({ server, client, host });
  orch.addRunner(id, name);
  return { connect: () => orch.connectRunner(id, { codex: client, host, fresh: false }) };
}

function waitFor<T>(pred: () => T | undefined | false, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      const v = pred();
      if (v) return resolve(v);
      if (Date.now() - start > ms) return reject(new Error("timed out"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

const texts = (threadId: string) => orch.store.messagesOf(threadId).map((m) => `${m.author}: ${m.text}`);
let pc1: { connect: () => Promise<void> };
let pc2: { connect: () => Promise<void> };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "ade-cloud-"));
  const memories = new Map<string, MapMemory>();
  orch = new Orchestrator({ store: new Store(null), memory: (id) => memories.get(id) ?? memories.set(id, new MapMemory()).get(id)!, hub: true, files: store });
  pc1 = await startPc("pc1", "AIMK2");
  pc2 = await startPc("pc2", "MAIN");
  await pc1.connect();
});

after(() => pcs.forEach((p) => p.server.stop()));

test("a cloud project needs no PC to be created and runs where a PC is on", async () => {
  orch.disconnectRunner("pc1");
  const project = await orch.createProject({ name: "Cloud" });
  assert.equal(project.repoPath, undefined);
  assert.equal(project.runnerId, undefined);
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  const sent = orch.sendUserMessage(coord.id, "/say 안녕하세요");
  await waitFor(() => texts(coord.id).some((t) => t.includes("켜져 있는 PC가 없어")));
  await pc1.connect();
  await sent;
  await waitFor(() => texts(coord.id).includes("coordinator: 안녕하세요"));
  assert.equal(coord.runnerId, "pc1");
  assert.ok(coord.cwd.startsWith(join(dir, "pc1")), "the coordinator got a folder on pc1");
});

test("a cloud thread's output stays viewable after its PC goes off", async () => {
  const project = orch.store.projects.find((p) => p.name === "Cloud")!;
  await orch.sendUserMessage(project.coordinatorThreadId, "후기 정리");
  const worker = await waitFor(() => orch.store.threadsOf(project.id).find((t) => t.kind === "worker"));
  await waitFor(() => worker.state === "done");
  assert.equal(worker.runnerId, "pc1");
  assert.equal(worker.worktree, null);
  writeFileSync(join(worker.cwd, "report.md"), "# 후기\n");
  await orch.sendUserMessage(worker.id, "/say 파일을 남겼습니다");
  await waitFor(() => files.has(`t/${worker.id}/report.md`));

  orch.disconnectRunner("pc1");
  const review = await orch.review(worker.id);
  assert.equal(review.stored, true);
  assert.deepEqual(review.files.map((f) => f.path), ["report.md"]);
  const file = await orch.readFile({ threadId: worker.id, path: "report.md" });
  assert.equal(Buffer.from(file!.data, "base64").toString(), "# 후기\n");
});

test("the coordinator moves to another PC with the chat so far", async () => {
  const project = orch.store.projects.find((p) => p.name === "Cloud")!;
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  await pc2.connect();
  await orch.sendUserMessage(coord.id, "/say MAIN에서 답합니다");
  await waitFor(() => texts(coord.id).includes("coordinator: MAIN에서 답합니다"));
  assert.equal(coord.runnerId, "pc2");
  assert.ok(texts(coord.id).some((t) => t.includes("AIMK2이(가) 꺼져 있어 MAIN에서 이어서 합니다")));
  // A worker that already ran stays on its PC; its messages wait for it.
  const worker = orch.store.threadsOf(project.id).find((t) => t.kind === "worker")!;
  void orch.sendUserMessage(worker.id, "/say 다시");
  await waitFor(() => texts(worker.id).some((t) => t.includes("AIMK2이(가) 연결되어 있지 않아")));
  assert.equal(worker.runnerId, "pc1");
});

test("a cloud project with a repository: code threads work on a clone and merging pushes", async () => {
  const remote = join(dir, "remote.git");
  const seed = join(dir, "seed");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", seed]);
  writeFileSync(join(seed, "README.md"), "hi\n");
  execFileSync("git", ["-C", seed, "add", "."]);
  execFileSync("git", ["-C", seed, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
  execFileSync("git", ["-C", seed, "push", "-q", remote, "main"]);

  const project = await orch.createProject({ name: "Repo", repoUrl: `file://${remote}` });
  await orch.sendUserMessage(project.coordinatorThreadId, "README 고치기");
  const worker = await waitFor(() => orch.store.threadsOf(project.id).find((t) => t.kind === "worker"));
  await waitFor(() => worker.state === "done");
  assert.equal(worker.runnerId, "pc2");
  assert.match(worker.worktree!.branch, /^ade\//);
  assert.equal(worker.worktree!.baseBranch, "main");
  writeFileSync(join(worker.worktree!.path, "README.md"), "hello\n");
  const result = await orch.mergeThread(worker.id);
  assert.match(result, /원격 저장소에 올렸습니다/);
  assert.equal(execFileSync("git", ["--git-dir", remote, "show", "main:README.md"]).toString(), "hello\n");
});

test("MCP servers added in ADE reach every PC's Codex, also one that connects later", async () => {
  orch.disconnectRunner("pc1");
  await orch.saveMcp({ name: "jarvis", url: "https://mcp.example.com/mcp", bearerToken: "secret-1" });
  await orch.saveMcp({ name: "notes", command: "node", args: ["notes.js"], env: { KEY: "v" } });
  const config = async (i: number) => ((await pcs[i]!.client.rpc.request("mock/inspect", {})) as { mcpServers: Record<string, any> }).mcpServers;
  assert.deepEqual((await config(1)).jarvis, { url: "https://mcp.example.com/mcp", http_headers: { Authorization: "Bearer secret-1" } });
  assert.deepEqual((await config(1)).notes, { command: "node", args: ["notes.js"], env: { KEY: "v" } });

  const state = await orch.mcpState();
  assert.deepEqual(state.servers.map((s) => [s.name, s.hasToken, s.envKeys]), [["jarvis", true, []], ["notes", false, ["KEY"]]]);
  assert.ok(!JSON.stringify(state).includes("secret-1"), "pages never get the token");
  assert.deepEqual((state.status.pc2 as any[]).map((s) => [s.name, s.managed, s.tools]), [["jarvis", true, ["echo"]], ["notes", true, ["echo"]]]);

  // An edit that keeps the secrets, a rename, and a removal.
  await orch.saveMcp({ name: "jarvis2", url: "https://mcp.example.com/v2" }, { previousName: "jarvis", keepSecrets: true });
  await orch.removeMcp("notes");
  const after = await config(1);
  assert.deepEqual(Object.keys(after), ["jarvis2"]);
  assert.equal(after.jarvis2.http_headers.Authorization, "Bearer secret-1");

  // pc1 was off; it catches up when it connects.
  await pc1.connect();
  assert.deepEqual(Object.keys(await config(0)), ["jarvis2"]);
  assert.match(await orch.mcpLogin("pc1", "jarvis2"), /oauth\/jarvis2/);
});

test("a large file goes up in pieces, and reaches another PC when the work moves there", async () => {
  orch.disconnectRunner("pc2");
  await pc1.connect();
  const project = await orch.createProject({ name: "Big file" });
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  const bytes = Buffer.alloc(UPLOAD_CHUNK + 10, 7);
  const { id, chunk } = await orch.beginUpload({ projectId: project.id }, "clip.mp4", "video/mp4", bytes.length);
  assert.deepEqual(await orch.uploadPart(id, 0, bytes.subarray(0, chunk)), { received: chunk, done: false });
  // A piece sent again (the page was unsure it arrived) changes nothing.
  assert.deepEqual(await orch.uploadPart(id, 0, bytes.subarray(0, chunk)), { received: chunk, done: false });
  assert.deepEqual(await orch.uploadPart(id, chunk, bytes.subarray(chunk)), { received: bytes.length, done: true });
  await orch.sendUserMessage(coord.id, "/say 받았습니다", [{ name: "clip.mp4", mime: "video/mp4", data: "", uploadId: id }]);
  await waitFor(() => texts(coord.id).includes("coordinator: 받았습니다"));
  const a = orch.store.messagesOf(coord.id).find((m) => m.attachments?.length)!.attachments![0]!;
  assert.equal(a.size, bytes.length);
  const file = decodeURIComponent(a.url.split("/").pop()!);
  assert.equal(a.path, `uploads/${file}`, "hub paths stay independent of any PC");
  assert.deepEqual(readFileSync(join(dir, "pc1", "projects", project.id, "uploads", file)), bytes);
  const range = await orch.readFile({ projectId: project.id, file }, { offset: 0, length: 4 });
  assert.ok(range);

  orch.disconnectRunner("pc1");
  await pc2.connect();
  await orch.sendUserMessage(coord.id, `/say 그 파일 ${a.path}`);
  const copy = join(dir, "pc2", "projects", project.id, "uploads", file);
  await waitFor(() => texts(coord.id).some((t) => t.startsWith("coordinator: 그 파일")));
  assert.equal(coord.runnerId, "pc2");
  assert.ok(existsSync(copy), "the file was copied to the PC the chat moved to");
  assert.deepEqual(readFileSync(copy), bytes);
  // Codex there was given the path on its own PC.
  assert.ok(texts(coord.id).some((t) => t.includes(copy)));
});

test("the shared folder carries files from a thread on one PC to a thread on another", async () => {
  orch.disconnectRunner("pc2");
  await pc1.connect();
  const project = await orch.createProject({ name: "Shared" });
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  await orch.sendUserMessage(coord.id, "/say 시작");
  await waitFor(() => texts(coord.id).includes("coordinator: 시작"));
  const first = join(dir, "pc1", "projects", project.id, "shared");
  assert.ok(existsSync(first), "the shared folder is made on the PC");
  writeFileSync(join(first, "data.csv"), "a,b\n1,2\n");
  const t = (await orch.spawnFromUser(project.id, "/say 다 만들었습니다"))!;
  await waitFor(() => t.state !== "working" && files.has(`s/${project.id}/data.csv`));

  orch.disconnectRunner("pc1");
  await pc2.connect();
  const t2 = (await orch.spawnFromUser(project.id, "/say 받았습니다"))!;
  await waitFor(() => texts(t2.id).includes("agent: 받았습니다"));
  assert.equal(t2.runnerId, "pc2");
  assert.equal(readFileSync(join(dir, "pc2", "projects", project.id, "shared", "data.csv"), "utf8"), "a,b\n1,2\n");
});

test("deleting a shared file removes the hub's copy and every PC's, and a PC that was off drops its own", async () => {
  const project = orch.store.projects.find((p) => p.name === "Shared")!;
  const onPc1 = join(dir, "pc1", "projects", project.id, "shared");
  const onPc2 = join(dir, "pc2", "projects", project.id, "shared");
  mkdirSync(join(onPc2, "models"), { recursive: true });
  writeFileSync(join(onPc2, "models", "big.gguf"), "weights");
  writeFileSync(join(onPc2, "keep.md"), "# keep\n");
  files.set(`s/${project.id}/models/big.gguf`, { mime: "application/octet-stream", data: Buffer.from("weights").toString("base64"), mtime: Date.now() });
  files.set(`s/${project.id}/models.txt`, { mime: "application/octet-stream", data: "", mtime: Date.now() });
  // pc1 is off and still has its copy of data.csv.
  assert.ok(existsSync(join(onPc1, "data.csv")));

  await orch.deleteShared(project.id, "models");
  assert.ok(!existsSync(join(onPc2, "models")), "the folder went from the PC that is on");
  assert.ok(!files.has(`s/${project.id}/models/big.gguf`), "and from the hub");
  assert.ok(files.has(`s/${project.id}/models.txt`), "a file whose name only starts the same stays");
  assert.ok(existsSync(join(onPc2, "keep.md")));

  await orch.deleteShared(project.id, "data.csv");
  assert.ok(!files.has(`s/${project.id}/data.csv`));
  orch.disconnectRunner("pc2");
  await pc1.connect();
  const t = (await orch.spawnFromUser(project.id, "/say 확인"))!;
  await waitFor(() => texts(t.id).includes("agent: 확인"));
  assert.ok(!existsSync(join(onPc1, "data.csv")), "pc1 dropped the copy it had while off");
  assert.ok(!files.has(`s/${project.id}/data.csv`), "and did not send it back");

  await assert.rejects(orch.deleteShared(project.id, "../outside"));
});
