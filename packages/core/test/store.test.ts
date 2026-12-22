import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../src/store.ts";
import { createLocalOrchestrator } from "../src/local.ts";
import { FileSettings } from "../src/settings-node.ts";
import { JsonBackend, openBackend, StoreOpenError } from "../src/store-node.ts";
import type { Message, Thread } from "../src/types.ts";

const thread = (id: string, projectId = "p1"): Thread => ({
  id, projectId, kind: "worker", title: id, state: "idle", codexThreadId: null, activeTurnId: null,
  cwd: "/", worktree: null, checklist: "", createdAt: 0, updatedAt: 0,
});
const msg = (i: number, threadId = "t1"): Message => ({ id: `m${i}`, threadId, author: "agent", text: `#${i}`, ts: i });

test("messages persist to SQLite, including edits, and page from the newest", () => {
  const dir = mkdtempSync(join(tmpdir(), "youhaness-store-"));
  const a = new Store(openBackend(dir));
  a.addProject({ id: "p1", name: "P", repoPath: "/", instructions: "", coordinatorThreadId: "t0", createdAt: 0 });
  a.addThread(thread("t1"));
  for (let i = 0; i < 10; i++) a.addMessage(msg(i));
  const m3 = a.message("m3")!;
  m3.text = "edited";
  a.touchMessage(m3);
  a.flush();
  assert.ok(existsSync(join(dir, "youhaness.db")));

  const b = new Store(openBackend(dir));
  assert.equal(b.messagesOf("t1").length, 10);
  assert.equal(b.message("m3")!.text, "edited");
  const last = b.page("t1", 4);
  assert.deepEqual(last.messages.map((m) => m.id), ["m6", "m7", "m8", "m9"]);
  assert.equal(last.hasMore, true);
  const older = b.page("t1", 4, "m6");
  assert.deepEqual(older.messages.map((m) => m.id), ["m2", "m3", "m4", "m5"]);
  assert.equal(b.page("t1", 4, "m2").hasMore, false);

  b.removeProject("p1");
  b.flush();
  assert.equal(new Store(openBackend(dir)).messagesOf("t1").length, 0);
});

test("an old state.json moves into SQLite once", () => {
  const dir = mkdtempSync(join(tmpdir(), "youhaness-store-"));
  writeFileSync(join(dir, "state.json"), JSON.stringify({
    version: 1,
    projects: [{ id: "p1", name: "Old", repoPath: "/", instructions: "", coordinatorThreadId: "t1", createdAt: 0 }],
    threads: [thread("t1")],
    messages: [msg(1), msg(2)],
    decisions: [],
  }));
  const s = new Store(openBackend(dir));
  assert.equal(s.projects[0]!.name, "Old");
  assert.equal(s.messagesOf("t1").length, 2);
  assert.ok(!existsSync(join(dir, "state.json")) && existsSync(join(dir, "state.json.migrated")));
  assert.equal(new Store(openBackend(dir)).messagesOf("t1").length, 2);
});

test("the JSON fallback applies row deltas, message edits and thread cascades", () => {
  const dir = mkdtempSync(join(tmpdir(), "youhaness-json-"));
  const open = () => new Store(new JsonBackend(join(dir, "state.json")));
  const a = open();
  a.addProject({ id: "p1", name: "JSON", repoPath: "/", instructions: "", coordinatorThreadId: "t1", createdAt: 0 });
  a.addThread(thread("t1")); a.addMessage(msg(1)); a.flush();
  const edited = a.message("m1")!;
  edited.text = "edited JSON"; a.touchMessage(edited); a.flush();
  const b = open();
  assert.equal(b.messagesOf("t1").length, 1);
  assert.equal(b.message("m1")!.text, "edited JSON");
  b.removeProject("p1"); b.flush();
  const c = open();
  assert.equal(c.projects.length, 0); assert.equal(c.threads.length, 0); assert.equal(c.messagesOf("t1").length, 0);
});

test("a damaged database is reported and kept, never replaced by an empty app", () => {
  const dir = mkdtempSync(join(tmpdir(), "youhaness-store-"));
  const file = join(dir, "youhaness.db");
  const bytes = "damaged ".repeat(1000);
  writeFileSync(file, bytes);
  assert.throws(() => openBackend(dir), (error) => error instanceof StoreOpenError && error.message.includes(file));
  assert.equal(readFileSync(file, "utf8"), bytes);
  assert.ok(!existsSync(join(dir, "state.json")));
  rmSync(file); // fails on Windows while a handle is still open
});

test("work left in state.json by the old fallback joins the database without replacing anything", () => {
  const dir = mkdtempSync(join(tmpdir(), "youhaness-store-"));
  const project = (id: string, name: string) => ({ id, name, repoPath: "/", instructions: "", coordinatorThreadId: `c-${id}`, createdAt: 0 });
  const a = new Store(openBackend(dir));
  a.addProject(project("p1", "Kept")); a.addThread(thread("t1")); a.addMessage(msg(1)); a.flush();
  writeFileSync(join(dir, "state.json.migrated"), "the first move");
  writeFileSync(join(dir, "state.json"), JSON.stringify({
    version: 1, projects: [project("p1", "Older"), project("p2", "Meanwhile")],
    threads: [thread("t1"), thread("t2", "p2")], messages: [{ ...msg(1), text: "older" }, msg(2, "t2")], decisions: [],
  }));
  const b = new Store(openBackend(dir));
  assert.deepEqual(b.projects.map((p) => p.name).sort(), ["Kept", "Meanwhile"]);
  assert.equal(b.message("m1")!.text, "#1");
  assert.equal(b.messagesOf("t2").length, 1);
  assert.equal(readFileSync(join(dir, "state.json.migrated"), "utf8"), "the first move");
  assert.equal(readdirSync(dir).filter((name) => name.startsWith("state.json.migrated-")).length, 1);
});

test("damaged settings are moved aside, the app starts with defaults and says so", async () => {
  for (const damaged of ["", "{\"language\":", "[]", "null"]) {
    const dir = mkdtempSync(join(tmpdir(), "youhaness-settings-"));
    writeFileSync(join(dir, "settings.json"), damaged);
    const { orch } = await createLocalOrchestrator(null, { dataDir: dir, timers: false });
    const kept = readdirSync(dir).find((name) => name.startsWith("settings.json.corrupt-"))!;
    assert.equal(readFileSync(join(dir, kept), "utf8"), damaged);
    assert.equal(orch.startupNotices.length, 1);
    assert.ok(orch.startupNotices[0]!.includes(kept));
    orch.setLanguage("ja", "ko");
    assert.equal(new FileSettings(join(dir, "settings.json"), () => assert.fail("the new file is sound")).get("language"), "ja");
    orch.setLanguage("ko", "ko");
  }
});
