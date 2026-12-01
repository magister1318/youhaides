import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptComposerFiles, stageComposerFiles, stagedComposerFiles } from "../src/composerFiles.ts";
import { markupFile, markupMime } from "../src/markup.ts";

test("markup produces a named file and retains it for only its owning thread's composer", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  t.after(() => { if (original) Object.defineProperty(globalThis, "window", original); else Reflect.deleteProperty(globalThis, "window"); });
  const delivered: string[] = [];
  events.addEventListener("youhaness:compose-files", (e) => {
    const owner = (e as CustomEvent<string>).detail;
    assert.ok(stagedComposerFiles(owner)?.length, "files exist before the composer is notified and viewer closes");
    delivered.push(owner);
  });
  const file = markupFile(new Blob(["flattened pixels"], { type: markupMime("image/jpeg", "camera.JPG") }), "camera.JPG");
  assert.equal(file.name, "camera-표시.jpg"); assert.equal(file.type, "image/jpeg");
  assert.equal(await file.text(), "flattened pixels");
  const png = markupFile(new Blob(["transparent pixels"], { type: "image/png" }), "screen.webp");
  assert.equal(png.name, "screen-표시.png"); assert.equal(png.type, "image/png");
  stageComposerFiles("owner", [file]);
  const first = stagedComposerFiles("owner")!;
  assert.equal(stagedComposerFiles("another"), undefined);
  stageComposerFiles("another", [png]);
  stageComposerFiles("owner", [png]);
  acceptComposerFiles("owner", first);
  assert.deepEqual(stagedComposerFiles("owner"), [file, png], "an old async acceptance cannot drop newly staged files");
  acceptComposerFiles("owner", stagedComposerFiles("owner")!);
  assert.equal(stagedComposerFiles("owner"), undefined);
  assert.deepEqual(stagedComposerFiles("another"), [png]);
  acceptComposerFiles("another", stagedComposerFiles("another")!);
  assert.deepEqual(delivered, ["owner", "another", "owner"]);
});
