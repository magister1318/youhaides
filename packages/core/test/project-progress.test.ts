import { test } from "node:test";
import assert from "node:assert/strict";
import { updateProject } from "../src/orchestrator/threads.ts";
import { callTool } from "../src/orchestrator/tools.ts";

test("project pins survive serialization, cap at 100 and do not affect a second project", () => {
  const projects: Record<string, {filePins?: string[]}> = { a:{}, b:{} };
  let changes = 0;
  const ctx = {
    store: { project: (id: string) => projects[id], touch: () => changes++ },
    emitUi: () => {}
  } as unknown as Parameters<typeof updateProject>[0];
  const set = (key:string, pinned = true) => updateProject(ctx, "a", {filePin:{key,pinned}});
  for (let i=0; i<101; i++) set("file"+i);
  set("file1");
  assert.equal(changes, 102);
  assert.equal(projects.a!.filePins!.length, 100);
  assert.equal(projects.a!.filePins![0], "file1");
  assert.ok(!projects.a!.filePins!.includes("file0"));
  assert.equal(projects.b!.filePins, undefined);
  assert.throws(() => set("   "));
  assert.throws(() => set("x".repeat(4097)));
  set("file1", false);
  assert.equal(JSON.parse(JSON.stringify(projects)).a.filePins.length, 99);
});

test("bad progress updates leave the previous checklist intact", async () => {
  const thread = { checklist: "✓ prior", projectId: "p" };
  let writes = 0;
  const ctx = {
    store: { threadByCodexId: () => thread, project: () => ({}) },
    touchThread: () => writes++
  } as unknown as Parameters<typeof callTool>[0];
  const update = (args: object) => callTool(ctx, {tool:"update_checklist",arguments:args} as Parameters<typeof callTool>[1]);
  for (const text of [null, undefined, " ", "title only", {}, "✓"]) {
    assert.equal((await update({text})).success, false);
  }
  assert.equal(writes, 0);
  assert.equal(thread.checklist, "✓ prior");
  assert.equal((await update({checklist:"# Plan\n- [x] first\n- [-] second\n- [ ] third"})).success, true);
  assert.equal(thread.checklist, "Plan\n✓ first\n✱ second\n○ third");
  await update({text:"진행\n✓ 시작\n✱ 확인"});
  assert.equal(thread.checklist, "진행\n✓ 시작\n✱ 확인");
});
