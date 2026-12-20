import assert from "node:assert/strict";
import { test } from "node:test";
import type { LibraryItem } from "../../../packages/core/src/types.ts";
import { attachmentFileView, libraryFileView, reviewFileView } from "../src/fileViews.ts";

const output: LibraryItem = { kind: "output", name: "plot.png", where: "reports", path: "reports/plot.png", url: "/thread-files/worker/reports/plot.png", threadId: "worker", ts: 1 };
const attachment: LibraryItem = { kind: "attachment", name: "photo.jpg", url: "/uploads/photo.jpg", threadId: "worker", ts: 1 };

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
