import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { backupDefaults } from "../src/backup-types.ts";
import { buildBackup, gitBlobSha, manifestPath, MB, readManifest, restoreBackup, stripSecrets } from "../src/backup/format.ts";
import { backupZip, readBackupZip } from "../src/backup/zip.ts";
import { GitHub, GitHubError, changedBlobs } from "../src/backup/github.ts";
import { MemorySettings } from "../src/settings.ts";
import { Store } from "../src/store.ts";
import { openBackend } from "../src/store-node.ts";
import type { Message, Project, Thread } from "../src/types.ts";

const dir = () => mkdtempSync(join(tmpdir(), "youhaness-backup-test-"));
const project: Project = { id: "p1", name: "Sample project", coordinatorThreadId: "c1", instructions: "Make a checklist", createdAt: 100 };
const thread = (id: string, kind: Thread["kind"]): Thread => ({
  id, projectId: "p1", kind, title: id, state: "idle", codexThreadId: null, activeTurnId: null,
  cwd: "", worktree: null, checklist: "✓ Work", createdAt: 100, updatedAt: 110,
});
const message: Message = { id: "m1", threadId: "t1", text: "A saved answer", author: "agent", ts: 110, partial: false };

async function fixture() {
  const dataDir = dir();
  const store = new Store(openBackend(dataDir));
  const settings = new MemorySettings();
  settings.set("language", "ja");
  settings.set("onboardingDone", true);
  store.addProject({ ...project });
  store.addThread(thread("c1", "coordinator"));
  store.addThread(thread("t1", "worker"));
  store.addMessage({ ...message });
  store.addDecision({ id: "d1", threadId: "t1", question: "Which?", options: ["A", "B"], chosen: 1, recommended: 0, createdAt: 110 });
  store.savePrompt({ id: "prompt1", title: "A prompt", body: "Try this", projectId: "p1" });
  const memory = join(dataDir, "projects", "p1", "memory");
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, "prefs.md"), "# Preferences\r\nKeep this line ending.\r\n");
  const at = new Date("2026-01-02T03:04:05Z");
  const exportTree = () => buildBackup(store, settings, dataDir, backupDefaults, "0.2.0", () => null, at);
  return { dataDir, store, settings, at, exportTree };
}

test("the ZIP and GitHub tree share a format that restores projects, threads, chats, decisions, routines and memory", async () => {
  const source = await fixture();
  source.store.project("p1")!.routines = [{ id: "r1", title: "Routine", task: "Task", everyMinutes: 60, code: false, nextAt: +source.at }];
  const tree = await source.exportTree();
  const chunks: Buffer[] = [];
  for await (const chunk of backupZip(tree)) chunks.push(Buffer.from(chunk));
  const archive = await readBackupZip(Buffer.concat(chunks));
  assert.deepEqual(archive, tree);

  const destination = dir();
  const settings = new MemorySettings();
  const store = new Store(openBackend(destination));
  const result = restoreBackup(archive, store, settings, destination);
  assert.deepEqual(result, { imported: ["Sample project"], skipped: [], reconnect: [] });
  assert.deepEqual(store.projects, source.store.projects.map((p) => ({ ...p, repoUrl: undefined })));
  assert.deepEqual(store.threads, source.store.threads);
  assert.deepEqual(store.messagesOf("t1"), [message]);
  assert.deepEqual(store.decisions, source.store.decisions);
  assert.deepEqual(store.prompts, source.store.prompts);
  assert.equal(settings.get("language"), "ja");
  assert.equal(settings.get("onboardingDone"), true);
  assert.equal(readFileSync(join(destination, "projects/p1/memory/prefs.md"), "utf8"), "# Preferences\r\nKeep this line ending.\r\n");
  const reloaded = new Store(openBackend(destination));
  assert.deepEqual(reloaded.messagesOf("t1"), [message]);
});

test("settings strip nested credentials, MCP environments and local GitHub and Codex state", async () => {
  const source = await fixture();
  const sample = {
    language: "en", token: "fixture", clientSecret: "fixture", DB_PASSWORD: "fixture", "api-key": "fixture",
    privateKey: "fixture", apiKey: "fixture", someEnv: "fixture", env: { SAFE: "fixture" },
    nested: [{ authorization: "fixture", Key: "fixture", keep: "retained" }],
  };
  assert.deepEqual(stripSecrets(sample), { language: "en", nested: [{ keep: "retained" }] });
  source.settings.set("sample", sample);
  source.settings.set("mcp.servers", [{ env: { PASSWORD: "fixture" } }]);
  source.settings.set("github.backup", { account: "fixture" });
  source.settings.set("tools.recent", ["fixture"]);
  const tree = await source.exportTree();
  assert.deepEqual(JSON.parse(tree.get("settings.json")!.toString()), { language: "ja", onboardingDone: true, sample: { language: "en", nested: [{ keep: "retained" }] } });
});

test("restore skips a project that already exists and reports absent folder hints", async () => {
  const source = await fixture();
  source.store.project("p1")!.repoPath = join(source.dataDir, "absent");
  const tree = await source.exportTree();
  const destination = dir();
  const settings = new MemorySettings();
  const store = new Store(openBackend(destination));
  const result = restoreBackup(tree, store, settings, destination);
  assert.deepEqual(result.reconnect, ["Sample project"]);
  assert.equal(store.project("p1")!.repoPath, undefined);
  assert.equal(store.project("p1")!.folderNeedsReconnect, source.store.project("p1")!.repoPath);
  store.project("p1")!.name = "Local edit";
  assert.deepEqual(restoreBackup(tree, store, settings, destination).skipped, ["Sample project"]);
  assert.equal(store.project("p1")!.name, "Local edit");
  assert.equal(store.messagesOf("t1").length, 1);
});

test("corruption and failed DB writes do not leave half-imported content", async () => {
  const source = await fixture();
  const intact = await source.exportTree();
  const destination = dir();
  const sqlite = openBackend(destination);
  const store = new Store(sqlite);
  const settings = new MemorySettings();
  const corrupt = new Map(intact).set("projects/p1/threads/t1.jsonl", Buffer.from("{corrupted"));
  assert.throws(() => restoreBackup(corrupt, store, settings, destination));
  assert.equal(store.projects.length, 0);
  assert.deepEqual(settings.snapshot(), {});
  const broken = new Store({ load: () => sqlite.load(), save: () => { throw new Error("simulated SQL failure"); } });
  assert.throws(() => restoreBackup(intact, broken, settings, destination), /simulated SQL failure/);
  assert.equal(broken.projects.length, 0);
  assert.equal(sqlite.load().projects.length, 0);
  assert.deepEqual(settings.snapshot(), {});
  assert.deepEqual(readdirSync(join(destination, "projects")), []);
});

test("attachments are opt-in and oversized files are recorded without loading them", async () => {
  const source = await fixture();
  const small = join(source.dataDir, "small.txt");
  const large = join(source.dataDir, "large.txt");
  writeFileSync(small, "small");
  writeFileSync(large, "");
  truncateSync(large, 51 * MB);
  source.store.addMessage({
    ...message, id: "m2", attachments: [
      { name: "small.txt", url: "/files/p1/small.txt", path: small, mime: "text/plain", size: 5 },
      { name: "large.txt", url: "/files/p1/large.txt", path: large, mime: "text/plain", size: 51 * MB },
    ],
  });
  assert.equal((await source.exportTree()).has("projects/p1/attachments/small.txt"), false);
  const tree = await buildBackup(source.store, source.settings, source.dataDir, { ...backupDefaults, includeAttachments: true, attachmentMB: 50 }, "0.2.0",
    (_project, attachment) => "url" in attachment ? attachment.path : null);
  assert.equal(tree.get("projects/p1/attachments/small.txt")!.toString(), "small");
  assert.deepEqual(readManifest(tree.get(manifestPath)).skippedFiles, [{ path: "projects/p1/attachments/large.txt", reason: "too-large" }]);
  const destination = dir();
  const store = new Store(openBackend(destination));
  restoreBackup(tree, store, new MemorySettings(), destination);
  const saved = store.message("m2")!.attachments![0]!;
  assert.equal(saved.path, join(destination, "projects", "p1", "uploads", "small.txt"));
  assert.equal(readFileSync(saved.path, "utf8"), "small");
});

test("Git SHA matches Git's blob header and unchanged paths are skipped", () => {
  assert.equal(gitBlobSha(Buffer.from("test\n")), "9daeafb9864cf43055ae93beb0afd6c7d144bfa4");
  const bytes = Buffer.from("test\n");
  const changed = changedBlobs(new Map([["same", bytes], ["different", bytes]]), new Map([["same", gitBlobSha(bytes)], ["different", gitBlobSha(Buffer.alloc(0))]]));
  assert.deepEqual(changed.map((row) => row.path), ["different"]);
});

test("GitHub refuses a public repository without making any writes", async () => {
  const { exportTree } = await fixture();
  const calls: string[] = [];
  const mock: typeof fetch = async (input, init) => {
    calls.push(`${init?.method} ${new URL(String(input)).pathname}`);
    return Response.json({ private: false, owner: { login: "example" }, default_branch: "main" });
  };
  await assert.rejects(new GitHub("fixture", mock).writeBackup("example", "youhaness-backup", await exportTree()), /private|비공개|非公開/);
  assert.deepEqual(calls, ["GET /repos/example/youhaness-backup"]);
});

test("GitHub uploads changed blobs, commits once and skips an unchanged backup", async () => {
  const source = await fixture();
  let current = "first", treeSha = "base";
  let files: Array<{ path: string; sha: string; mode: string; type: string }> = [];
  let nextTree = files;
  let advanceRef = false;
  const contents = new Map<string, Buffer>();
  const writes: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/repos/example/youhaness-backup", "");
    if (init?.method === "GET") {
      if (path === "") return Response.json({ private: true, owner: { login: "example" }, default_branch: "main" });
      if (path.startsWith("/git/ref/heads/")) return Response.json({ object: { sha: current } });
      if (path.startsWith("/git/commits/")) return Response.json({ tree: { sha: treeSha } });
      if (path.startsWith("/git/trees/")) return Response.json({ tree: files });
      if (path.startsWith("/git/blobs/")) return Response.json({ encoding: "base64", content: contents.get(path.split("/").at(-1)!)!.toString("base64") });
    }
    writes.push(path);
    const data = JSON.parse(String(init?.body));
    if (path === "/git/blobs") {
      const bytes = Buffer.from(data.content, "base64"), sha = gitBlobSha(bytes);
      assert.ok(!contents.has(sha), "a blob should only upload once");
      contents.set(sha, bytes);
      return Response.json({ sha });
    }
    if (path === "/git/trees") {
      nextTree = [...new Map([...files, ...data.tree].map((item) => [item.path, item])).values()].filter((entry) => entry.sha !== null);
      if (advanceRef) {
        current = "concurrent";
        advanceRef = false;
      }
      return Response.json({ sha: "new-tree" });
    }
    if (path === "/git/commits") {
      assert.deepEqual(data.parents, [current]);
      assert.match(data.message, /^Backup .* from PC 1$/);
      return Response.json({ sha: "next" });
    }
    if (path === "/git/refs/heads/main") {
      assert.equal(data.force, false);
      files = nextTree; treeSha = "new-tree"; current = data.sha;
      return Response.json({});
    }
    return new Response(null, { status: 404 });
  };
  const client = new GitHub("fixture", request);
  const tree = await source.exportTree();
  assert.equal((await client.writeBackup("example", "youhaness-backup", tree)).changed, true);
  assert.equal(writes.filter((path) => path === "/git/commits").length, 1);
  writes.length = 0;
  assert.equal((await client.writeBackup("example", "youhaness-backup", tree)).changed, false);
  assert.deepEqual(writes, []);
  source.store.addMessage({ ...message, id: "m2", text: "New content" });
  advanceRef = true;
  assert.equal((await client.writeBackup("example", "youhaness-backup", await source.exportTree())).changed, true);
  assert.equal(writes.filter((path) => path === "/git/blobs").length, 2);
  assert.equal(writes.filter((path) => path === "/git/trees").length, 2);
  assert.equal(writes.filter((path) => path === "/git/commits").length, 1);
  const preview = await client.preview("example", "youhaness-backup");
  assert.equal(preview.manifest.projects[0]!.threads, 2);
  assert.deepEqual(await client.readBackup("example", "youhaness-backup", preview.revision), await source.exportTree());
});

test("GitHub defers a rate-limited request to the supplied retry time", async () => {
  const now = Date.now();
  let calls = 0;
  const mock: typeof fetch = async () => {
    calls++;
    return new Response(null, { status: 403, headers: { "retry-after": "60" } });
  };
  await assert.rejects(new GitHub("fixture", mock).account(), (error) =>
    error instanceof GitHubError && error.status === 403 && !!error.retryAt && error.retryAt >= now + 60_000);
  assert.equal(calls, 1);
});

/** The tree with files replaced (manifest sizes and hashes kept consistent), optionally as another format version. */
function rewritten(tree: Map<string, Buffer>, files: Record<string, unknown>, version?: number): Map<string, Buffer> {
  const out = new Map(tree);
  const manifest = JSON.parse(out.get(manifestPath)!.toString("utf8"));
  for (const [path, value] of Object.entries(files)) {
    const bytes = Buffer.from(JSON.stringify(value));
    out.set(path, bytes);
    manifest.files[path] = { size: bytes.length, sha: gitBlobSha(bytes) };
  }
  if (version !== undefined) manifest.version = version;
  out.set(manifestPath, Buffer.from(JSON.stringify(manifest)));
  return out;
}

test("format 2 carries calendar routines and run history; format 1 backups restore unchanged", async () => {
  const source = await fixture();
  const removed = Array.from({ length: 130 }, (_, i) => ({ routineId: "r2", revision: 1, scheduledAt: i, requestedAt: i, manual: false, skipped: 0, skips: Array.from({ length: 70 }, (_, j) => ({ at: j, reason: "running" })) }));
  source.store.project("p1")!.routines = [
    { id: "r1", title: "Routine", task: "Task", everyMinutes: 60, code: false, nextAt: +source.at },
    { id: "r2", title: "Weekly", task: "Task", everyMinutes: 1440, code: false, nextAt: +source.at, revision: 3, calendar: { kind: "weekly", zone: "Europe/Berlin", time: "09:00", days: [1] }, removedRuns: removed as never },
  ];
  const tree = await source.exportTree();
  assert.equal(readManifest(tree.get(manifestPath)).version, 2);
  const exported = JSON.parse(tree.get("routines.json")!.toString("utf8")).p1;
  assert.equal(exported[1].removedRuns.length, 100, "history is capped in the backup");

  const store = new Store(openBackend(dir()));
  restoreBackup(tree, store, new MemorySettings(), dir());
  const [plain, weekly] = store.project("p1")!.routines!;
  assert.deepEqual(plain, { id: "r1", title: "Routine", task: "Task", everyMinutes: 60, code: false, nextAt: +source.at });
  assert.deepEqual(weekly!.calendar, { kind: "weekly", zone: "Europe/Berlin", time: "09:00", days: [1] });
  assert.equal(weekly!.removedRuns!.length, 100);
  assert.equal(weekly!.removedRuns![0]!.skips!.length, 50);

  // A backup written by 1.4.0: version 1, interval routines, `routineRun: true` threads.
  const legacyThread = { ...JSON.parse(tree.get("projects/p1/threads/t1.json")!.toString("utf8")), routineRun: true };
  const v1 = rewritten(tree, { "routines.json": { p1: [{ id: "r1", title: "Routine", task: "Task", everyMinutes: 60, code: false, nextAt: 5 }] }, "projects/p1/threads/t1.json": legacyThread }, 1);
  const old = new Store(openBackend(dir()));
  restoreBackup(v1, old, new MemorySettings(), dir());
  assert.deepEqual(old.project("p1")!.routines, [{ id: "r1", title: "Routine", task: "Task", everyMinutes: 60, code: false, nextAt: 5 }]);
  assert.equal(old.thread("t1")!.routineRun?.legacy, true);

  // Calendars are checked again on restore.
  const bad = rewritten(tree, { "routines.json": { p1: [{ id: "r3", title: "Bad", task: "Task", everyMinutes: 1440, code: false, nextAt: 5, calendar: { kind: "monthly", zone: "Mars/Base", time: "09:00", day: 1 } }] } });
  const refused = new Store(openBackend(dir()));
  assert.throws(() => restoreBackup(bad, refused, new MemorySettings(), dir()));
  assert.equal(refused.projects.length, 0);
  assert.throws(() => readManifest(rewritten(tree, {}, 3).get(manifestPath)));
});

test("an attachment edited after it was sent restores, also from backups that kept its old size", async () => {
  const source = await fixture();
  const file = join(source.dataDir, "note.txt");
  writeFileSync(file, "edited and now longer");
  source.store.addMessage({ ...message, id: "m2", attachments: [{ name: "note.txt", mime: "text/plain", size: 3, path: file, url: "/files/p1/note.txt" }] });
  const tree = await buildBackup(source.store, source.settings, source.dataDir, { ...backupDefaults, includeAttachments: true }, "1.5.1", () => file, source.at);
  const path = "projects/p1/threads/t1.jsonl";
  assert.match(tree.get(path)!.toString(), /"size":21/);

  const old = new Map(tree);
  const rows = Buffer.from(tree.get(path)!.toString().replace('"size":21', '"size":3'));
  const manifest = JSON.parse(tree.get(manifestPath)!.toString());
  manifest.files[path] = { size: rows.length, sha: gitBlobSha(rows) };
  old.set(path, rows).set(manifestPath, Buffer.from(JSON.stringify(manifest)));
  for (const backup of [tree, old]) {
    const destination = dir();
    const store = new Store(openBackend(destination));
    assert.deepEqual(restoreBackup(backup, store, new MemorySettings(), destination).imported, ["Sample project"]);
    const [attachment] = store.message("m2")!.attachments!;
    assert.equal(attachment!.size, 21);
    assert.equal(readFileSync(attachment!.path, "utf8"), "edited and now longer");
  }
});
