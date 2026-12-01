import assert from "node:assert/strict";
import { test } from "node:test";
import { clampPan, containScale, createImageGeometry, fitPosition, imageGeometry, initialFit, pinchPair, pinchPosition } from "../src/imageGeometry.ts";

const view = { width: 360, height: 600 };

test("gallery change resets zoom and pan, then fits the newly loaded natural size", () => {
  const viewport = { width: 950, height: 600 };
  let state = imageGeometry(createImageGeometry("tall", "contain"), { type: "resize", view: viewport });
  state = imageGeometry(state, { type: "load", source: "tall", image: { width: 800, height: 1500 } });
  assert.equal(state.position.scale, 0.4);
  state = imageGeometry(state, { type: "fit", mode: "original" });
  state = imageGeometry(state, { type: "position", update: () => ({ scale: 2, x: -300, y: -500 }) });
  state = imageGeometry(state, { type: "source", source: "wide" });
  assert.equal(state.image, null); assert.equal(state.mode, "contain");
  assert.deepEqual(state.position, { scale: 1, x: 0, y: 0 });
  const loading = state;
  assert.equal(imageGeometry(state, { type: "load", source: "tall", image: { width: 800, height: 1500 } }), loading);
  state = imageGeometry(state, { type: "load", source: "wide", image: { width: 2000, height: 600 } });
  assert.equal(state.mode, "contain"); assert.equal(state.position.scale, 0.475);
  assert.deepEqual(state.position, fitPosition("contain", state.image!, viewport));
});

test("a remounted gallery image fits correctly regardless of load/viewport measurement order", () => {
  const image = { width: 2000, height: 600 };
  let measuredFirst = imageGeometry(createImageGeometry("next", "contain"), { type: "resize", view });
  measuredFirst = imageGeometry(measuredFirst, { type: "load", source: "next", image });
  let loadedFirst = imageGeometry(createImageGeometry("next", "contain"), { type: "load", source: "next", image });
  loadedFirst = imageGeometry(loadedFirst, { type: "resize", view });
  assert.deepEqual(loadedFirst, measuredFirst);
  assert.equal(loadedFirst.position.scale, 0.18);
  const resized = imageGeometry(loadedFirst, { type: "resize", view: { width: 600, height: 360 } });
  assert.equal(resized.mode, "contain"); assert.equal(resized.position.scale, 0.3);
});

test("same-sized gallery images still reset the previous fit and free zoom", () => {
  const image = { width: 900, height: 1500 };
  let state = imageGeometry(createImageGeometry("a"), { type: "resize", view });
  state = imageGeometry(state, { type: "load", source: "a", image });
  state = imageGeometry(state, { type: "fit", mode: "width" });
  state = imageGeometry(state, { type: "source", source: "b" });
  state = imageGeometry(state, { type: "load", source: "b", image });
  assert.equal(state.mode, "contain"); assert.deepEqual(state.position, fitPosition("contain", image, view));
});

test("initial fit keeps ordinary images contained and opens extreme images at their leading edge", () => {
  assert.equal(initialFit({ width: 1200, height: 900 }, view), "contain");
  assert.equal(initialFit({ width: 800, height: 6000 }, view), "width");
  assert.equal(initialFit({ width: 6000, height: 400 }, view), "height");
  assert.equal(fitPosition("width", { width: 800, height: 6000 }, view).y, 0);
  assert.equal(fitPosition("height", { width: 6000, height: 400 }, view).x, 0);
});

test("aspect threshold is strict at 2.5 fitted viewports", () => {
  assert.equal(initialFit({ width: 360, height: 1500 }, view), "contain");
  assert.equal(initialFit({ width: 360, height: 1501 }, view), "width");
  assert.equal(initialFit({ width: 900, height: 600 }, view), "contain");
  assert.equal(initialFit({ width: 901, height: 600 }, view), "height");
});

test("fit modes use natural pixels, allow downscaling and cap at 16 natural pixels per CSS pixel", () => {
  const image = { width: 1200, height: 2400 };
  assert.equal(containScale(image, view), 0.25);
  assert.equal(fitPosition("width", image, view).scale, 0.3);
  assert.equal(fitPosition("original", image, view).scale, 1);
  assert.equal(fitPosition("contain", { width: 1, height: 1 }, view).scale, 16);
});

test("pan clamps both oversized axes and centres undersized axes", () => {
  assert.deepEqual(clampPan({ scale: 2, x: -9999, y: 9999 }, { width: 400, height: 400 }, view), { scale: 2, x: -440, y: 0 });
  assert.deepEqual(clampPan({ scale: 0.5, x: 999, y: -999 }, { width: 400, height: 400 }, view), { scale: 0.5, x: 80, y: 200 });
  assert.deepEqual(clampPan({ scale: 1, x: 30, y: -70 }, view, view), { scale: 1, x: 0, y: 0 });
});

test("clamping remains reachable over a range of scales and pan offsets", () => {
  const image = { width: 2300, height: 3900 };
  for (const scale of [0.01, 0.1, 1, 4, 16]) for (const offset of [-1e6, -12, 0, 12, 1e6]) {
    const p = clampPan({ scale, x: offset, y: -offset }, image, view);
    for (const [position, space, length] of [[p.x, view.width, image.width * scale], [p.y, view.height, image.height * scale]]) {
      if (length! > space!) assert.ok(position! <= 0 && position! >= space! - length!);
      else assert.equal(position, (space! - length!) / 2);
    }
  }
});

test("pinch preserves the image point under a moving centre", () => {
  const position = { scale: 0.5, x: -20, y: -30 };
  const before = { x: 100, y: 200 };
  const after = { x: 120, y: 180 };
  const next = pinchPosition(position, before, after, 2, 0.1);
  assert.deepEqual(next, { scale: 1, x: -120, y: -280 });
  assert.equal((before.x - position.x) / position.scale, (after.x - next.x) / next.scale);
  assert.equal((before.y - position.y) / position.scale, (after.y - next.y) / next.scale);
});

test("pinch clamps scale before applying anchor math and supports pure two-finger pan", () => {
  assert.deepEqual(pinchPosition({ scale: 8, x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 100 }, 10, 0.1), { scale: 16, x: -100, y: -100 });
  assert.equal(pinchPosition({ scale: 1, x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, 0.001, 0.05).scale, 0.05);
  assert.deepEqual(pinchPosition({ scale: 1, x: -100, y: -100 }, { x: 10, y: 10 }, { x: 20, y: 30 }, 1, 0.1), { scale: 1, x: -90, y: -80 });
});

test("pinch pair computes midpoint and distance, with fewer than two pointers allowed", () => {
  assert.equal(pinchPair([{ x: 0, y: 0 }]), null);
  assert.deepEqual(pinchPair([{ x: 0, y: 0 }, { x: 6, y: 8 }]), { centre: { x: 3, y: 4 }, distance: 10 });
});
