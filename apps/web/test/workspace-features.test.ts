import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message, SavedPrompt, Snapshot, Thread } from "../../../packages/core/src/types.ts";
import { galleryImages, swipeStep } from "../src/gallery.ts";
import { BOARD_GROUPS, statusLabel, waitingThreads, matchesQuery, libraryRows, boardRows, boardGroup, filterPrompts, insertPrompt, latestReply, opensPromptPicker, queuedInputPreview, replyPreview, sortThreads } from "../src/workspaceLogic.ts";
import { reduceState, type YouhanessState } from "../src/useYouhaness.ts";
import { startupIntent } from "../src/share.ts";

const thread = (id: string, patch: Partial<Thread> = {}): Thread => ({ id, projectId: "p", kind: "worker", title: id, state: "idle", codexThreadId: null, activeTurnId: null, cwd: "", worktree: null, checklist: "", createdAt: 1, updatedAt: 100, ...patch });
const message = (id: string, patch: Partial<Message> = {}): Message => ({ id, threadId: "t", author: "agent", text: "", ts: 1, ...patch });
const snapshot = (): Snapshot => ({ projects: [{ id: "p", name: "P", instructions: "", coordinatorThreadId: "c", runnerId: "pc", createdAt: 1 }], threads: [], messages: [], runners: [{ id: "pc", name: "PC", online: true } as any], approvals: [], decisions: [] });

test("gallery follows conversation order, attachments before outputs, and keeps repeated images", () => {
  const rows = [message("m1", { attachments: [{ name: "camera", mime: "image/jpeg", url: "/one", path: "one", size: 1 }, { name: "note.txt", mime: "text/plain", url: "/text", path: "text", size: 1 }], outputs: [{ threadId: "producer", path: "plot.PNG" }] }), message("m2", { outputs: [{ threadId: "producer", path: "plot.PNG" }, { threadId: "t", path: "doc.md" }] }), message("other", { threadId: "other", outputs: [{ threadId: "other", path: "other.png" }] })];
  const images = galleryImages(rows, "t");
  assert.deepEqual(images.map((f) => f.galleryKey), ["m1:a0", "m1:o0", "m2:o0"]);
  assert.equal(images[0]!.mime, "image/jpeg"); assert.equal(images[1]!.threadId, "producer"); assert.equal(images[1]!.galleryThreadId, "t");
});

test("swipe needs 50px, a horizontal gesture and a short duration, and never navigates while zoomed", () => {
  assert.equal(swipeStep(-50, 5, 800, false), 1); assert.equal(swipeStep(70, -10, 200, false), -1);
  for (const [x, y, ms, zoom] of [[49, 0, 200, false], [60, 50, 200, false], [80, 0, 801, false], [-100, 0, 200, true]] as const) assert.equal(swipeStep(x, y, ms, zoom), 0);
});

test("file metadata pages merge independently of conversation history and reconnect invalidates them", () => {
  let state = { ...snapshot(), outbox: [], historyReceived: {} } as YouhanessState;
  state = reduceState(state, { type: "fileHistory", threadId: "t", messages: [message("m3"), message("m4")], hasMore: true });
  state = reduceState(state, { type: "fileHistory", threadId: "t", beforeId: "m3", messages: [message("m1"), message("m2")], hasMore: false });
  assert.deepEqual(state.fileHistory!.t!.messages.map((m) => m.id), ["m1", "m2", "m3", "m4"]); assert.equal(state.messages.length, 0);
  state = reduceState(state, { type: "snapshot", snapshot: snapshot() }); assert.deepEqual(state.fileHistory, {});
});

test("prompt filtering respects project scope, Korean, body search, case and saved order", () => {
  const prompts: SavedPrompt[] = [{ id: "a", title: "검토", body: "Review 코드", order: 2 }, { id: "b", title: "요약", body: "코드 요약", projectId: "p", order: 1 }, { id: "c", title: "다른 프로젝트", body: "코드", projectId: "q" }];
  assert.deepEqual(filterPrompts(prompts, "p", " 코드 ").map((p) => p.id), ["b", "a"]);
  assert.deepEqual(filterPrompts(prompts, "q", "review").map((p) => p.id), ["a"]);
  assert.equal(filterPrompts(prompts, "p", "없음").length, 0);
});

test("insertion replaces the slash or selection and preserves text on both sides of the cursor", () => {
  assert.deepEqual(insertPrompt("/", "저장한 내용", 0, 1), { text: "저장한 내용", cursor: 6 });
  assert.deepEqual(insertPrompt("앞뒤", "중간", 1), { text: "앞중간뒤", cursor: 3 });
  assert.deepEqual(insertPrompt("앞선택뒤", "본문", 1, 3), { text: "앞본문뒤", cursor: 3 });
  assert.equal(insertPrompt("/help", "", 5).text, "/help");
});

test("prompt events sync devices, and old snapshots default to an empty prompt list", () => {
  let state = { ...snapshot(), outbox: [] } as YouhanessState;
  state = reduceState(state, { type: "savedPrompts", prompts: [{ id: "p", title: "제목", body: "본문" }] }); assert.equal(state.savedPrompts!.length, 1);
  state = reduceState(state, { type: "snapshot", snapshot: snapshot() }); assert.deepEqual(state.savedPrompts, []);
});

test("slash is ordinary text without prompts available to the current project", () => {
  assert.equal(opensPromptPicker("", "/", [], "p"), false);
  assert.equal(opensPromptPicker("", "/", [{ id: "q", title: "Other", body: "Body", projectId: "q" }], "p"), false);
});

test("only a slash typed into an empty draft opens available prompts", () => {
  for (const projectId of [undefined, "p"]) {
    const prompts = [{ id: "p", title: "Saved", body: "Body", projectId }];
    assert.equal(opensPromptPicker("", "/", prompts, "p"), true);
    for (const [before, after] of [["text", "text/"], ["/", "/help"], ["", "/help"], [" ", " /"]]) {
      assert.equal(opensPromptPicker(before!, after!, prompts, "p"), false);
    }
  }
});

test("queued preview edits user text without truncation and unwraps legacy messages", () => {
  const full = "지시 ".repeat(200);
  assert.equal(queuedInputPreview({ userText: full, text: "internal metadata", images: [] }), full);
  assert.equal(queuedInputPreview({ text: '<message from="user">\n수정할 내용\n</message>', images: [] }), "수정할 내용");
  assert.equal(queuedInputPreview({ text: '<message from="user">\n&lt;message from="x"> 가 뭐예요?\n</message>', images: [] }), '<message from="x"> 가 뭐예요?');
});

test("thread pins stay in pin order despite new activity and other threads stay in creation order", () => {
  const rows = [thread("new", { createdAt: 5, updatedAt: 3, state: "done" }), thread("second", { pinnedAt: 20, updatedAt: 600 }), thread("first", { pinnedAt: 10, updatedAt: 1 }), thread("old")];
  assert.deepEqual(rows.sort(sortThreads).map((t) => t.id), ["first", "second", "new", "old"]);
});

test("board approvals and unanswered decisions take priority and archived rows are excluded", () => {
  const s = snapshot(); s.approvals = [{ id: "a", threadId: "t" } as any];
  assert.equal(boardGroup(s, thread("t", { state: "working" }), 100), "approval");
  assert.equal(boardGroup(s, thread("t", { archived: true }), 100), null);
  s.approvals = []; s.decisions = [{ id: "d", threadId: "t", chosen: null, options: [] } as any];
  assert.equal(boardGroup(s, thread("t"), 100), "decision");
  s.decisions[0]!.withdrawn = true; assert.equal(boardGroup(s, thread("t"), 100), null);
});

test("coordinator threads never appear on the board, including approvals, queues and completion", () => {
  const s = snapshot(); s.approvals = [{ id: "a", threadId: "c" } as any];
  for (const state of ["idle", "working", "review", "failed", "done"] as const) {
    assert.equal(boardGroup(s, thread("c", { kind: "coordinator", state, pendingInputs: [{ text: "waiting", images: [] }] }), 100), null);
    assert.equal(boardGroup(s, thread("other", { kind: "coordinator", state }), 100), null);
  }
  assert.equal(boardGroup(s, thread("c", { state: "done" }), 100), null);
});

test("board snippets strip internal tags, directives and Markdown while retaining readable text", () => {
  assert.equal(replyPreview('## **완료**: [결과](https://example.test)와 `코드`\n<decision id="d" question="Q" chosen="A" />'), "완료: 결과와 코드");
  assert.equal(replyPreview('<message from="thread">\n- [x] **정리** ![사진](image.png)\n</message>\n::notification{title="internal"}'), "정리 사진");
  assert.equal(replyPreview('본문\n<internal>숨겨야 할\n내용</internal>\n<!-- internal -->'), "본문");
  assert.equal(replyPreview('```ts\n  final   line\n```\n<decision id="d" />'), "final line");
  assert.equal(replyPreview('<decision id="d" />\n::done{}'), "");
});

test("a metadata-only reply falls back to the latest readable agent reply", () => {
  const s = snapshot(); s.messages = [message("plain", { text: "**완료했습니다.**" }), message("metadata", { text: '<decision id="d" chosen="A" />', ts: 2 })];
  assert.equal(latestReply(s, "t"), "완료했습니다.");
});

test("board separates running work from queued input on an offline or unassigned PC", () => {
  const s = snapshot(); const pending = [{ text: "지시", images: [] }];
  assert.equal(boardGroup(s, thread("t", { state: "working", activeTurnId: "run", pendingInputs: pending }), 100), "working");
  s.runners[0]!.online = false;
  assert.equal(boardGroup(s, thread("t", { state: "working", pendingInputs: pending }), 100), "idle");
  assert.equal(boardGroup(s, thread("t", { state: "review" }), 100), "review");
  s.projects[0]!.runnerId = undefined; assert.equal(boardGroup(s, thread("t", { pendingInputs: pending }), 100), "idle");
});

test("board recent completion uses state age and excludes anything older than 24 hours", () => {
  const s = snapshot(); const now = 100_000_000;
  assert.equal(boardGroup(s, thread("t", { state: "done", stateSince: now - 86400_000 }), now), "done");
  assert.equal(boardGroup(s, thread("t", { state: "done", updatedAt: now, stateSince: now - 86400_001 }), now), null);
  assert.equal(boardGroup(s, thread("t", { state: "done", updatedAt: now - 10 }), now), "done");
  s.messages.push(message("reply", { text: "끝났습니다.", ts: now - 10 }));
  assert.equal(boardGroup(s, thread("t", { state: "idle", updatedAt: now - 10 }), now), "done");
  assert.equal(boardGroup(s, thread("t", { state: "failed", updatedAt: now - 10 }), now), "failed");
});

test("board last line comes from the latest reply, ignoring tool activity and user input", () => {
  const s = snapshot(); s.messages = [message("old", { text: "old" }), message("reply", { text: "첫 줄\n마지막 줄\n", ts: 2 }), message("tool", { text: "tool", ts: 3, activity: { kind: "tool", summary: "tool", status: "completed" } }), message("user", { author: "user", text: "user", ts: 4 })];
  assert.equal(latestReply(s, "t"), "마지막 줄"); assert.equal(latestReply(s, "empty"), "");
});

test("status board PWA intent is consumed without losing a thread deep link", () => {
  const intent = startupIntent("https://youhaness.test/?board=1&other=keep#thread=worker");
  assert.equal(intent.board, true); assert.equal(intent.cleanUrl, "/?other=keep#thread=worker");
});

test("board project counts track decisions, archive and status changes", () => {
  const s = snapshot();
  s.projects.push({ ...s.projects[0]!, id: "q", name: "Q", coordinatorThreadId: "cq" });
  s.threads = [thread("a", { state: "working" }), thread("b", { state: "working", stateSince: 200 }),
    thread("c"), thread("cq", { projectId: "q" }), thread("d", { projectId: "q", state: "review" }),
    thread("e", { archived: true, state: "working" })];
  const ids = (project: string) => boardRows(s, 300, project).flatMap(row => row.threads.map(t => t.id));
  assert.deepEqual(ids("p"), ["b", "a"]);
  assert.deepEqual(ids("q"), ["d"]);
  assert.equal(ids("").length, 3);
  assert.deepEqual(ids("missing"), []);
  s.decisions.push({ threadId: "a", chosen: null } as Snapshot["decisions"][number]);
  const pending = boardGroup(s, s.threads[0]!, 300);
  assert.deepEqual(boardRows(s, 300, "p").find(row => row.group === pending)?.threads.map(t => t.id), ["a"]);
  s.decisions = [];
  assert.equal(boardRows(s, 300).find(row => row.group === pending)?.threads.length, 0);
});

test("thread and library search and pin ordering are independent of activity", () => {
  const rows = [thread("z", {updatedAt: 999}), thread("a"), thread("b",{createdAt: 2})];
  assert.deepEqual(rows.sort(sortThreads).map(t=>t.id), ["b","a","z"]);
  assert.equal(matchesQuery(" TEST ", undefined, "✱ Test changes"), true);
  assert.equal(matchesQuery("absent", "present"), false);
  const files = ["a", "b", "c"].map(url => ({url, name:url, kind:"output" as const, ts:0}));
  assert.deepEqual(libraryRows(files, ["c","missing","a"], false).map(i=>i.url), ["c","a","b"]);
  assert.deepEqual(libraryRows(files, ["c","missing"], true).map(i=>i.url), ["c"]);
  assert.deepEqual(files.map(i=>i.url), ["a","b","c"]);
});

test("a thread has one status: approval, then decision, then its own state", () => {
  const s = snapshot();
  s.decisions = [{ id: "d", threadId: "t", chosen: null, options: [] } as any, { id: "e", threadId: "u", chosen: 0, options: [] } as any];
  assert.deepEqual([...waitingThreads(s)], [["t", "decision"]]);
  s.approvals = [{ id: "a", threadId: "t" } as any];
  assert.equal(waitingThreads(s).get("t"), "approval");
  assert.equal(statusLabel("decision"), "결정 필요");
  assert.equal(statusLabel("approval"), "승인 필요");
  assert.equal(statusLabel("failed"), "실패");
  assert.equal(BOARD_GROUPS[0], "failed");
});
