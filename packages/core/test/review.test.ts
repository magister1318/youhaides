import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reviewThread } from "../src/review.ts";
import type { Thread } from "../src/types.ts";

function repository() {
  const path = mkdtempSync(join(tmpdir(), "youhaness-review-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", path, "-c", "user.name=Test", "-c", "user.email=test.invalid", ...args], { encoding: "utf8", windowsHide: true }).trim();
  git("init", "-q");
  // The default, whatever this machine is set to.
  git("config", "core.quotePath", "true");
  writeFileSync(join(path, "옛 이름.md"), "one\ntwo\nthree\nfour\nfive\n");
  writeFileSync(join(path, "지울 파일.txt"), "gone\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  const thread = { id: "t1", worktree: { path, branch: "work", base: git("rev-parse", "HEAD") } } as Thread;
  return { path, git, thread };
}

test("review lists new, staged, renamed and deleted files whose names are not plain ASCII", async () => {
  const { path, git, thread } = repository();
  mkdirSync(join(path, "보고 자료"));
  writeFileSync(join(path, "보고 자료", "보고서 1.md"), "새 줄\n");
  writeFileSync(join(path, "[a]*.txt".replace("*", "")), "literal\n");
  writeFileSync(join(path, "ステージ.txt"), "staged\n");
  git("add", "ステージ.txt");
  renameSync(join(path, "옛 이름.md"), join(path, "새 이름.md"));
  git("add", "-A", "옛 이름.md", "새 이름.md");
  rmSync(join(path, "지울 파일.txt"));

  const { diff, files } = await reviewThread(thread);
  assert.deepEqual(Object.fromEntries(diff!.files.map((f) => [f.path, [f.status, f.added, f.removed]])), {
    "[a].txt": ["A", 1, 0],
    "ステージ.txt": ["A", 1, 0],
    "보고 자료/보고서 1.md": ["A", 1, 0],
    "새 이름.md": ["R100", 0, 0],
    "지울 파일.txt": ["D", 0, 1],
  });
  assert.match(diff!.patch, /^diff --git a\/보고 자료\/보고서 1\.md b\/보고 자료\/보고서 1\.md$/m);
  assert.deepEqual(files.map((f) => f.path).sort(), ["[a].txt", "ステージ.txt", "보고 자료/보고서 1.md", "새 이름.md"].sort());
});

test("review handles more new files than fit on a command line", async () => {
  const { path, thread } = repository();
  for (let i = 0; i < 700; i++) writeFileSync(join(path, `${"긴이름".repeat(15)}-${i}.txt`), "x\n");
  assert.equal((await reviewThread(thread)).diff!.files.length, 700);
});
