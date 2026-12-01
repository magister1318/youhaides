import assert from "node:assert/strict";
import { test } from "node:test";
import { changeMarks, emptyMarks, flattenSize, markupMime, redoMarks, undoMarks, type Mark } from "../src/markup.ts";
const a: Mark = { tool: "pen", color: "red", width: 3, points: [{ x: 1, y: 1 }, { x: 5, y: 5 }] };
test("flattening preserves aspect ratio without upscaling and caps both orientations at 4096", () => {
  assert.deepEqual(flattenSize(8000, 6000), { width: 4096, height: 3072 });
  assert.deepEqual(flattenSize(3000, 12000), { width: 1024, height: 4096 });
  assert.deepEqual(flattenSize(360, 120), { width: 360, height: 120 });
  assert.deepEqual(flattenSize(1, 100_000), { width: 1, height: 4096 });
  for (const [w, h] of [[NaN, 1], [1, Infinity], [0, 100], [-1, 100]]) assert.throws(() => flattenSize(w!, h!));
  assert.equal(markupMime("image/jpeg", "photo"), "image/jpeg"); assert.equal(markupMime("", "PHOTO.JPG"), "image/jpeg"); assert.equal(markupMime("image/png", "screen.png"), "image/png");
});
test("undo/redo restore marks and clear; a new stroke branches history without mutating old states", () => {
  const empty = emptyMarks(); assert.equal(undoMarks(empty), empty); assert.equal(redoMarks(empty), empty);
  const one = changeMarks(empty, [a]), two = changeMarks(one, [a, { ...a, tool: "arrow" }]);
  const undone = undoMarks(two); assert.deepEqual(undone.marks, [a]); assert.deepEqual(redoMarks(undone).marks, two.marks);
  const cleared = changeMarks(two, []); assert.deepEqual(undoMarks(cleared).marks, two.marks); assert.deepEqual(redoMarks(undoMarks(cleared)).marks, []);
  const branch = changeMarks(undone, [{ ...a, tool: "text", text: "여기" }]); assert.equal(branch.future.length, 0); assert.equal(one.marks.length, 1); assert.equal(empty.marks.length, 0);
});
