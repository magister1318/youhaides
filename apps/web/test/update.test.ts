import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message } from "../../../packages/core/src/types.ts";
import { fileGroup, threadFileView, threadFiles } from "../src/gallery.ts";
import { pickFiles } from "../src/FilePicker.tsx";
import { clock, playerKey } from "../src/VideoPlayer.tsx";
import { createImageGeometry, fitPosition, imageGeometry } from "../src/imageGeometry.ts";

const messages: Message[] = [
  { id: "m1", threadId: "t", author: "user", text: "", ts: 1, attachments: [{ name: "brief.pdf", url: "/uploads/brief.pdf", mime: "application/pdf", path: "brief.pdf", size: 1 }] },
  { id: "m2", threadId: "t", author: "agent", text: "", ts: 2, outputs: [{ threadId: "t", path: "out/shorts.mp4" }, { threadId: "t", path: "cover.png" }] },
  { id: "x", threadId: "other", author: "agent", text: "", ts: 3, outputs: [{ threadId: "other", path: "else.png" }] },
  { id: "m3", threadId: "t", author: "agent", text: "", ts: 4, outputs: [{ threadId: "t", path: "out/shorts.mp4" }] },
];

test("T06 thread files list every kind once, at the latest place, with origin and folder", () => {
  const files = threadFiles(messages, "t");
  assert.deepEqual(files.map((f) => f.name), ["brief.pdf", "cover.png", "shorts.mp4"]);
  assert.equal(files[0].origin, "attachment");
  assert.equal(files[2].origin, "output");
  assert.equal(files[2].where, "out");
  assert.equal(files[2].at, 4);
  assert.equal(files[2].galleryKey, "m3:o0");
});

test("T06 the opened file joins its conversation list and keeps its own url", () => {
  const files = threadFiles(messages, "t");
  const opened = { name: "shorts.mp4", path: "out/shorts.mp4", threadId: "t", url: "/thread-files/t/out/shorts.mp4?v=1" };
  const view = threadFileView(opened, files, "t")!;
  assert.equal(view.siblings?.length, 3);
  assert.equal(view.siblings?.[2].url, opened.url);
  assert.equal(view.galleryThreadId, "t");
  assert.equal(view.at, 4);
  assert.equal(threadFileView({ name: "nope.txt", url: "/nope" }, files, "t"), null);
});

test("T06 picker filters by chip and words", () => {
  const files = threadFiles(messages, "t");
  assert.equal(fileGroup("a.MOV"), "video");
  assert.equal(fileGroup("a.png"), "image");
  assert.equal(fileGroup("a.md"), "doc");
  assert.deepEqual(pickFiles(files, "video", "").map((r) => r.index), [2]);
  assert.deepEqual(pickFiles(files, "all", "  OUT/ ").map((r) => r.file.name), ["shorts.mp4"]);
  assert.deepEqual(pickFiles(files, "image", "brief"), []);
});

test("T03 player clock and keys", () => {
  assert.equal(clock(5), "0:05");
  assert.equal(clock(3723), "1:02:03");
  assert.equal(clock(NaN), "0:00");
  const k = (key: string, target: unknown = null, mod = {}) => playerKey({ key, ctrlKey: false, metaKey: false, altKey: false, ...mod }, target as EventTarget);
  assert.equal(k("j"), "back");
  assert.equal(k("L"), "forward");
  assert.equal(k("k"), "toggle");
  assert.equal(k(" "), "toggle");
  assert.equal(k(" ", { tagName: "BUTTON" }), null);
  assert.equal(k("j", { tagName: "TEXTAREA" }), null);
  assert.equal(k("f", null, { ctrlKey: true }), null);
  assert.equal(k("ArrowLeft"), null);
});

test("T01 a tall video fits inside the stage and is never blown up past its size", () => {
  const view = { width: 900, height: 600 };
  let state = imageGeometry(createImageGeometry("v", "contain", 1), { type: "resize", view });
  state = imageGeometry(state, { type: "load", source: "v", image: { width: 1080, height: 1920 } });
  assert.equal(state.position.scale, 600 / 1920);
  const small = fitPosition("contain", { width: 320, height: 240 }, view, 1);
  assert.equal(small.scale, 1);
});
