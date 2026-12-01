import assert from "node:assert/strict";
import { test } from "node:test";
import { linkPath, mentionedFiles, outputPath } from "../src/outputs.ts";
test("output paths stay inside the thread folder", () => {
  assert.equal(outputPath("C:\\Users\\me\\.youhaness\\t1", "C:\\users\\me\\.youhaness\\t1\\out\\r.md"), "out/r.md");
  assert.equal(outputPath("/home/a/t1", "./r.md"), "r.md");
  assert.equal(outputPath("/home/a/t1", "/home/a/t10/r.md"), null);
  assert.equal(outputPath("/home/a/t1", "../x.md"), null);
  assert.equal(outputPath("/home/a/t1", "`r.md`"), "r.md");
  assert.deepEqual(mentionedFiles("see out\\r.md and notes", [{ path: "out/r.md" }, { path: "notes" }, { path: "a.md" }]), ["out/r.md"]);
});
test("file names count only as whole names", () => {
  assert.deepEqual(mentionedFiles("old-report.md 참고", [{ path: "report.md" }]), []);
  assert.deepEqual(mentionedFiles("`report.md`에 정리. ", [{ path: "report.md" }]), ["report.md"]);
  assert.deepEqual(mentionedFiles("끝: report.md.", [{ path: "report.md" }]), ["report.md"]);
  assert.deepEqual(mentionedFiles("[보고서](out/report.md)", [{ path: "out/report.md" }]), ["out/report.md"]);
});

test("links to files by local path name files of the folder", () => {
  const root = "C:\\Users\\me\\.youhaness\\t1";
  const text = "[수정한 15초 영상 보기](C:\\Users\\me\\.youhaness\\t1\\out\\host_15s.mp4) 와 [메모](</C:/Users/me/.youhaness/t1/notes 1.md>)";
  assert.deepEqual(mentionedFiles(text, [{ path: "out/host_15s.mp4" }, { path: "notes 1.md" }, { path: "x.md" }], 8, root), ["out/host_15s.mp4", "notes 1.md"]);
  assert.deepEqual(mentionedFiles("[a](/home/b/t2/r.md)", [{ path: "r.md" }], 8, "/home/a/t1"), []);
  assert.equal(linkPath("file:///C:/a%20b/x.mp4"), "C:/a b/x.mp4");
  assert.equal(linkPath("/C:/a/x.ts:12"), "C:/a/x.ts");
  assert.equal(linkPath("https://example.com/x.mp4"), null);
});

test("a PC reads a range of a file and says the whole size", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { LocalHost } = await import("../src/host-local.ts");
  const root = mkdtempSync(join(tmpdir(), "youhaness-range-"));
  writeFileSync(join(root, "song.mp3"), Buffer.from("0123456789"));
  const host = new LocalHost(root);
  const part = await host.readFile({ kind: "thread", root, path: "song.mp3" }, { offset: 3, length: 4 });
  const { statSync } = await import("node:fs");
  const mtime = Math.round(statSync(join(root, "song.mp3")).mtimeMs);
  assert.deepEqual(part, { mime: "audio/mpeg", data: Buffer.from("3456").toString("base64"), size: 10, mtime });
  const tail = await host.readFile({ kind: "thread", root, path: "song.mp3" }, { offset: 8, length: 100 });
  assert.equal(Buffer.from(tail!.data, "base64").toString(), "89");
});
