import assert from "node:assert/strict";
import { test } from "node:test";
import type { LibraryItem, Message } from "../../../packages/core/src/types.ts";
import { attachmentFileView, libraryFileView, reviewFileView } from "../src/fileViews.ts";
import { galleryImages, imageGalleryFile } from "../src/gallery.ts";

const output: LibraryItem = { kind: "output", name: "plot.png", where: "reports", path: "reports/plot.png", url: "/thread-files/worker/reports/plot.png", threadId: "worker", ts: 1 };
const attachment: LibraryItem = { kind: "attachment", name: "photo.jpg", url: "/uploads/photo.jpg", threadId: "worker", ts: 1 };
const shared: LibraryItem = { kind: "shared", name: "shared.png", where: "images", url: "/shared-files/p/images/shared.png", ts: 1 };
const messages: Message[] = [{ id: "m", threadId: "worker", author: "agent", text: "", ts: 1,
  attachments: [{ name: attachment.name, url: attachment.url, mime: "image/jpeg", path: "photo.jpg", size: 1 }],
  outputs: [{ threadId: "worker", path: output.path! }],
}];

test("results-tab files retain the owning thread, served URL and normalized relative path", () => {
  const file = reviewFileView({ path: "reports\\plot.png", url: output.url, size: 12, mtime: 1 }, "worker");
  assert.deepEqual(file, { name: "plot.png", url: output.url, where: "reports", path: "reports/plot.png", threadId: "worker", galleryThreadId: "worker" });
  assert.equal(reviewFileView({ path: "plot.png", url: output.url, size: 12, mtime: 1 }, "worker").where, undefined);
});

test("library outputs retain the owner and path for gallery, markup and relative links", () => {
  assert.deepEqual(libraryFileView(output), { name: output.name, url: output.url, where: "reports", path: output.path, threadId: "worker", galleryThreadId: "worker" });
});

for (const threadId of ["worker", "coordinator", "thread-missing-from-snapshot"]) {
  test(`library attachments retain their ${threadId} owner without needing thread metadata`, () => {
    const file = libraryFileView({ ...attachment, threadId });
    assert.equal(file.threadId, threadId);
    assert.equal(file.galleryThreadId, threadId);
    assert.equal(file.path, undefined);
    assert.equal(file.url, attachment.url);
  });
}

test("both results-tab and library images resolve to the same full conversation gallery", () => {
  const images = galleryImages(messages, "worker");
  const files = [reviewFileView({ path: output.path!, url: output.url, size: 12, mtime: 1 }, "worker"), libraryFileView(output), libraryFileView(attachment)];
  for (const initial of files) {
    const file = imageGalleryFile(initial, images);
    assert.equal(file.galleryThreadId, "worker");
    assert.equal(file.siblings?.length, 2);
    assert.equal(file.galleryKey, initial.url === attachment.url ? "m:a0" : "m:o0");
    assert.deepEqual(file.siblings?.map((image) => image.url), [attachment.url, output.url]);
  }
});

test("images without an owning thread have neither markup ownership nor a library gallery", () => {
  const initial = libraryFileView(shared);
  assert.equal(initial.where, "공용 폴더/images");
  for (const image of [initial, libraryFileView({ ...attachment, threadId: undefined })]) {
    const file = imageGalleryFile({ ...image, siblings: [image, libraryFileView(output)] }, galleryImages(messages, "worker"));
    assert.equal(file.galleryThreadId ?? file.threadId, undefined);
    assert.equal(file.siblings, undefined);
  }
});

test("before history arrives, the fallback gallery keeps image cards and excludes other files", () => {
  const file = libraryFileView(output);
  const siblings = [file, libraryFileView(attachment), libraryFileView({ ...attachment, threadId: "other" }), libraryFileView(shared), libraryFileView({ ...output, name: "notes.md" })];
  assert.deepEqual(imageGalleryFile({ ...file, siblings }, []).siblings, siblings.slice(0, 4));
  assert.equal(imageGalleryFile(file, []).siblings, undefined);
});

test("conversation attachment cards keep ownership even when an image has a generic MIME type", () => {
  const file = attachmentFileView({ ...messages[0]!.attachments![0]!, mime: "application/octet-stream" }, "worker", "m:a0");
  assert.equal(file.galleryThreadId, "worker");
  assert.equal(file.galleryKey, "m:a0");
  assert.equal(imageGalleryFile(file, galleryImages(messages, "worker")).siblings?.length, 2);
});

test("gallery occurrence keys keep repeated images on their selected occurrence", () => {
  const images = galleryImages([...messages, { ...messages[0]!, id: "later", ts: 2 }], "worker");
  const initial = { ...libraryFileView(output), galleryKey: "later:o0" };
  assert.equal(imageGalleryFile(initial, images).galleryKey, "later:o0");
});

test("non-image library files retain their existing list navigation", () => {
  const file = { ...libraryFileView(output), name: "notes.md", siblings: [libraryFileView(shared)] };
  assert.equal(imageGalleryFile(file, []), file);
});
