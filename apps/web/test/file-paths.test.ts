import assert from "node:assert/strict";
import { test } from "node:test";
import { middleTruncate, relativeThreadFile, threadFileUrl } from "../src/filePaths.ts";

test("middle truncation preserves the extension, both ends and Unicode characters", () => {
  assert.equal(middleTruncate("short.png", 20), "short.png");
  assert.equal(middleTruncate("a-very-long-chart-name.png", 15), "a-very-lon….png");
  const result = middleTruncate("한글📊아주긴파일이름입니다.jpeg", 12);
  assert.ok(result.startsWith("한글📊"));
  assert.ok(result.endsWith(".jpeg"));
  assert.equal(Array.from(result).length, 12);
  assert.equal(middleTruncate("long-filename", 1), "…");
  assert.equal(middleTruncate("long-filename", 2), "l…");
  assert.equal(Array.from(middleTruncate("filename.verylongextension", 8)).length, 8);
});

test("thread files encode individual segments using the existing output URL scheme", () => {
  assert.equal(threadFileUrl("worker-1", "reports/한글 chart.png"), "/thread-files/worker-1/reports/%ED%95%9C%EA%B8%80%20chart.png");
});

test("markdown images resolve against the document's own directory", () => {
  assert.deepEqual(relativeThreadFile("chart.png", "worker-1", "reports/readme.md"), {
    name: "chart.png", threadId: "worker-1", path: "reports/chart.png", url: "/thread-files/worker-1/reports/chart.png",
  });
  assert.equal(relativeThreadFile("../images/plot%20one.png#L12", "t", "reports/readme.md")?.path, "images/plot one.png");
  assert.equal(relativeThreadFile(".\\chart.png", "t", "reports\\readme.md")?.path, "reports/chart.png");
  assert.equal(relativeThreadFile("chart.png?raw=1", "t", "readme.md")?.url, "/thread-files/t/chart.png");
});

test("relative paths cannot escape the thread or turn external URLs into thread files", () => {
  for (const href of ["../../secret.png", "../secret.png", "https://example.org/a.png", "//example.org/a.png", "data:image/png;base64,aaa", "javascript:alert(1)", "/other.png", "C:\\x.png", "file:///x.png", "#here", "%2e%2e/secret.png"]) {
    assert.equal(relativeThreadFile(href, "t", "readme.md"), null, href);
  }
});
