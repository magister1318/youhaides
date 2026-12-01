import assert from "node:assert/strict";
import { test } from "node:test";
import { fitPosition } from "../src/imageGeometry.ts";
import { beginMarkup, emptyMarkupInput, endMarkup, markupCloseAction, moveMarkup } from "../src/markupInput.ts";
import { changeMarks, emptyMarks, flattenSize, redoMarks, undoMarks, type MarkTool } from "../src/markup.ts";

const size = { width: 1000, height: 1000 }, view = { width: 360, height: 360 };
const z = fitPosition("contain", size, view);
const style = { tool: "pen" as MarkTool, color: "#ef4444", width: 3, text: "여기" };

test("primary contact draws in flattened image pixels regardless of input device", () => {
  // The browser adapters pass the same primary button for touch, mouse and pen.
  for (const device of ["touch", "mouse", "pen"]) {
    const start = beginMarkup(emptyMarkupInput(), 1, { x: 36, y: 72 }, 0, size, z, style);
    const moved = moveMarkup(start, 1, { x: 180, y: 216 }, size, view, z);
    const end = endMarkup(moved.input, 1);
    assert.deepEqual(end.mark?.points, [{ x: 100, y: 200 }, { x: 500, y: 600 }], device);
    assert.equal(end.mark!.width * z.scale, 3);
    assert.equal(end.input.pointers.size, 0);
    assert.equal(endMarkup(end.input, 1).mark, undefined, "lost capture after pointerup cannot commit twice");
    assert.equal(start.mark?.points.length, 1, "moves leave earlier states intact");
  }
});

test("flattened backing coordinates stay independent of the fitted CSS view, even below 10% zoom", () => {
  const backing = flattenSize(8000, 6000), phone = { width: 328, height: 300 };
  const position = fitPosition("contain", backing, phone);
  const start = beginMarkup(emptyMarkupInput(), 1, { x: 164, y: 150 }, 0, backing, position, style);
  assert.deepEqual(start.mark?.points, [{ x: 2048, y: 1536 }]);
  assert.equal(start.mark!.width * position.scale, 3);
  assert.deepEqual(backing, { width: 4096, height: 3072 });
  assert.equal(backing.width * position.scale, phone.width);
});

test("secondary buttons, letterboxing, blank text and unrelated pointers never commit marks", () => {
  const empty = emptyMarkupInput();
  for (const button of [1, 2, 5]) assert.equal(beginMarkup(empty, 1, { x: 10, y: 10 }, button, size, z, style), empty);
  const outside = beginMarkup(empty, 1, { x: -1, y: 100 }, 0, size, z, style);
  assert.equal(endMarkup(outside, 1).mark, undefined);
  const blank = beginMarkup(empty, 1, { x: 10, y: 10 }, 0, size, z, { ...style, tool: "text", text: "  " });
  assert.equal(endMarkup(blank, 1).mark, undefined);
  assert.deepEqual(moveMarkup(empty, 99, { x: 10, y: 10 }, size, view, z), { input: empty, position: z });
});

test("two contacts cancel the stroke, pinch and pan, and remaining contact cannot draw", () => {
  let input = beginMarkup(emptyMarkupInput(), 1, { x: 100, y: 180 }, 0, size, z, style);
  input = beginMarkup(input, 2, { x: 200, y: 180 }, 0, size, z, style);
  assert.equal(input.mark, undefined);
  let next = moveMarkup(input, 2, { x: 300, y: 180 }, size, view, z);
  assert.equal(next.position.scale, z.scale * 2);
  assert.equal(next.position.x, -100);
  let ended = endMarkup(next.input, 2);
  assert.equal(ended.mark, undefined); assert.equal(ended.input.gesture, true);
  next = moveMarkup(ended.input, 1, { x: 120, y: 190 }, size, view, next.position);
  assert.equal(next.position.x, -80); assert.equal(next.input.mark, undefined);
  ended = endMarkup(next.input, 1);
  assert.equal(ended.mark, undefined); assert.equal(ended.input.gesture, false);
  assert.ok(beginMarkup(ended.input, 3, { x: 100, y: 100 }, 0, size, next.position, style).mark);
});

test("pointer cancellation and third contacts never leak an unfinished stroke into history", () => {
  const one = beginMarkup(emptyMarkupInput(), 1, { x: 100, y: 100 }, 0, size, z, style);
  assert.equal(endMarkup(one, 1, true).mark, undefined);
  let input = beginMarkup(one, 2, { x: 200, y: 100 }, 0, size, z, style);
  input = beginMarkup(input, 3, { x: 250, y: 100 }, 0, size, z, style);
  for (const id of [1, 2, 3]) {
    const next = endMarkup(input, id, id === 2);
    assert.equal(next.mark, undefined); input = next.input;
  }
  assert.deepEqual(input, emptyMarkupInput());
});

test("all four tools keep their starting style; strokes participate in undo, redo and clear", () => {
  let history = emptyMarks();
  for (const tool of ["pen", "arrow", "rectangle", "text"] as const) {
    const start = beginMarkup(emptyMarkupInput(), 1, { x: 36, y: 36 }, 0, size, z, { ...style, tool });
    const next = moveMarkup(start, 1, { x: 72, y: 72 }, size, view, z);
    const mark = endMarkup(next.input, 1).mark!;
    assert.equal(mark.tool, tool); assert.equal(mark.points.length, tool === "text" ? 1 : 2);
    if (tool === "text") assert.equal(mark.text, "여기");
    history = changeMarks(history, [...history.marks, mark]);
  }
  assert.equal(history.marks.length, 4);
  assert.equal(undoMarks(history).marks.length, 3);
  assert.deepEqual(redoMarks(undoMarks(history)).marks, history.marks);
  assert.deepEqual(undoMarks(changeMarks(history, [])).marks, history.marks);
});

test("leaving clean closes; unsent marks ask once; sending and an open question veto close", () => {
  assert.equal(markupCloseAction(false, false, false), "close");
  assert.equal(markupCloseAction(false, true, false), "confirm");
  assert.equal(markupCloseAction(false, true, true), "ignore");
  assert.equal(markupCloseAction(true, true, false), "ignore");
  assert.equal(markupCloseAction(true, false, false), "ignore");
  assert.equal(markupCloseAction(false, true, false), "confirm", "cancel leaves marks eligible for one question on the next attempt");
});
