import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CodexAppServer } from "../../core/src/codex/appServer.ts";
import { CodexClient } from "../../core/src/codex/client.ts";
import { JsonRpcPeer } from "../../core/src/codex/rpc.ts";
import { remoteHost } from "../../core/src/host.ts";
import { LocalHost } from "../../core/src/host-local.ts";
import { memoryIndex, type Memory } from "../../core/src/memory.ts";
import { Orchestrator } from "../../core/src/orchestrator.ts";
import { Store } from "../../core/src/store.ts";
import { bridge } from "../src/runner.ts";

const here = dirname(fileURLToPath(import.meta.url));
let pc: CodexAppServer;
let orch: Orchestrator;
let hubSide: CodexClient;
let repo: string;
let runnerPeer: JsonRpcPeer;
let memories: Map<string, MapMemory>;

/** Hub and runner peers wired back to back, asynchronously, like a socket. */
function pair(): [JsonRpcPeer, JsonRpcPeer] {
  let a!: JsonRpcPeer, b!: JsonRpcPeer;
  a = new JsonRpcPeer((m) => setImmediate(() => b.receive(JSON.parse(JSON.stringify(m)))));
  b = new JsonRpcPeer((m) => setImmediate(() => a.receive(JSON.parse(JSON.stringify(m)))));
  return [a, b];
}

class MapMemory implements Memory {
  files = new Map<string, string>();
  list = () => [...this.files].map(([name, c]) => ({ name, description: c.split("\n")[0]! }));
  read = (n: string) => this.files.get(n) ?? null;
  write = (n: string, c: string) => void this.files.set(n, c);
  delete = (n: string) => void this.files.delete(n);
  index = () => memoryIndex(this.list());
}

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "ade-bridge-"));
  repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, "README.md"), "hi\n");
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);

  pc = new CodexAppServer({ command: [process.execPath, "--import", "tsx", join(here, "../../core/test/mock-app-server.ts")] });
  await pc.start();
  const [hubPeer, rp] = pair();
  runnerPeer = rp;
  bridge(runnerPeer, pc, new LocalHost(join(dir, "data")));
  hubSide = new CodexClient();
  hubSide.attach(hubPeer, pc.version);
  memories = new Map<string, MapMemory>();
  orch = new Orchestrator({
    store: new Store(null),
    memory: (id) => memories.get(id) ?? memories.set(id, new MapMemory()).get(id)!,
    hub: true,
  });
  orch.addRunner("pc1", "집 PC");
  await orch.connectRunner("pc1", { codex: hubSide, host: remoteHost((m, p) => hubPeer.request(m, p)), fresh: true });
});

after(() => pc.stop());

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

test("the hub runs a project on a PC: Codex and git work travel through the runner", async () => {
  const info = orch.snapshot().runners[0]!;
  assert.equal(info.online, true);
  assert.equal(info.account.email, "mock@example.com");
  assert.equal(info.codexDefaults.version, "0.164.0");

  const project = await orch.createProject({ name: "Remote", repoPath: repo, runnerId: "pc1" });
  assert.equal(project.runnerId, "pc1");
  await orch.sendUserMessage(project.coordinatorThreadId, "README 다듬기");
  const worker = await waitFor(() => orch.store.threadsOf(project.id).find((t) => t.kind === "worker"));
  await waitFor(() => worker.state === "done");
  assert.match(worker.worktree!.branch, /^ade\/readme-/);
  const review = await orch.review(worker.id);
  assert.ok(review.diff, "diff came back from the PC");
});

test("messages to an offline PC wait and are delivered when it reconnects", async () => {
  const project = orch.store.projects[0]!;
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  orch.disconnectRunner("pc1");
  assert.equal(orch.runnerInfo("pc1")!.online, false);
  const sent = orch.sendUserMessage(coord.id, "/say 돌아왔습니다");
  await waitFor(() => texts(coord.id).some((t) => t.includes("연결되어 있지 않아")));
  await orch.connectRunner("pc1", { codex: hubSide, host: remoteHost((m, p) => hubSide.rpc.request(m, p)), fresh: false });
  await sent;
  await waitFor(() => texts(coord.id).includes("coordinator: 돌아왔습니다"));
});

test("a PC whose Codex restarted marks its running turns interrupted", async () => {
  const project = orch.store.projects[0]!;
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  coord.activeTurnId = "turn_gone";
  coord.state = "working";
  await orch.connectRunner("pc1", { codex: hubSide, host: remoteHost((m, p) => hubSide.rpc.request(m, p)), fresh: true });
  assert.equal(coord.interrupted, true);
  assert.equal(coord.state, "idle");
  assert.ok(texts(coord.id).some((t) => t.includes("집 PC의 Codex가 다시 시작되어")));
});

/** A new hub over the same stored state, as after a deploy, and the PC reconnecting with the same Codex. */
async function restartHub(): Promise<void> {
  orch.disconnectRunner("pc1");
  orch = new Orchestrator({ store: orch.store, memory: (id) => memories.get(id) ?? memories.set(id, new MapMemory()).get(id)!, hub: true });
  orch.addRunner("pc1", "집 PC");
  await orch.connectRunner("pc1", { codex: hubSide, host: remoteHost((m, p) => hubSide.rpc.request(m, p)), fresh: false });
}

test("a hub restart keeps a running turn going and delivers queued user input after it ends", async () => {
  const project = orch.store.projects[0]!;
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  delete coord.interrupted;
  await orch.sendUserMessage(coord.id, "/hold");
  await waitFor(() => coord.activeTurnId);
  await restartHub();
  assert.equal(coord.state, "working");
  assert.ok(coord.activeTurnId, "the turn is still known");
  assert.equal(coord.interrupted, undefined);
  await orch.sendUserMessage(coord.id, "/say 배포 뒤에도 이어집니다");
  assert.equal(coord.pendingInputs?.length, 1);
  assert.ok(!texts(coord.id).includes("coordinator: 배포 뒤에도 이어집니다"));
  await pc.interruptTurn(coord.codexThreadId!, coord.activeTurnId!);
  await waitFor(() => texts(coord.id).includes("coordinator: 배포 뒤에도 이어집니다"));
  await waitFor(() => coord.activeTurnId === null && coord.state === "idle");
});

test("an approval asked before a hub restart is asked again and its answer reaches Codex", async () => {
  const project = orch.store.projects[0]!;
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  await orch.sendUserMessage(coord.id, "/cmd ls\n/say 명령 끝");
  await waitFor(() => orch.snapshot().approvals.length === 1);
  await restartHub();
  assert.equal(orch.snapshot().approvals.length, 0, "the new hub never saw it");
  runnerPeer.resendPending();
  const again = await waitFor(() => orch.snapshot().approvals[0]);
  assert.equal(again.summary, "ls");
  orch.resolveApproval(again.id, "accept");
  await waitFor(() => texts(coord.id).includes("coordinator: 명령 끝"));
  await waitFor(() => coord.state === "idle");
});

test("a turn that ended while the hub was away is settled when the PC reconnects", async () => {
  const project = orch.store.projects[0]!;
  const coord = orch.store.thread(project.coordinatorThreadId)!;
  coord.activeTurnId = "turn_finished_meanwhile";
  coord.state = "working";
  await restartHub();
  assert.equal(coord.activeTurnId, null);
  assert.equal(coord.state, "idle");
  assert.equal(coord.interrupted, undefined);
});
