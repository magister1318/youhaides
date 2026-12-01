import assert from "node:assert/strict";
import { test } from "node:test";
import { exportPages, markdownMessage, zipBlob } from "../src/backup.ts";
import JSZip from "jszip";
test("browser export follows cursors and cancellation stops further export pages", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => { calls.push(url); const after = new URL(url, "https://example.test").searchParams.get("after"); return Response.json(after ? { rows: [{ id: "second" }], next: null } : { rows: [{ id: "first" }], next: "cursor" }); });
  const ctl = new AbortController(); const pages = exportPages("id", "messages", ctl.signal, "thread");
  assert.deepEqual((await pages.next()).value, [{ id: "first" }]); ctl.abort(); await assert.rejects(pages.next(), /abort/i); assert.equal(calls.length, 1); assert.match(calls[0]!, /threadId=thread/);
  const all: unknown[] = []; for await (const page of exportPages("id", "projects", new AbortController().signal)) all.push(...page); assert.deepEqual(all, [{ id: "first" }, { id: "second" }]);
});
test("Markdown exports conversation text and lists attachments and outputs", () => {
  const m = { id: "m", threadId: "t", author: "user" as const, text: "내용", ts: 1, attachments: [{ name: "첨부.png", mime: "image/png", size: 10, path: "/uploads/image", url: "/files/p/image" }], outputs: [{ threadId: "t", path: "결과.txt" }] };
  const text = markdownMessage(m); assert.match(text, /내용/); assert.match(text, /첨부 파일/); assert.match(text, /\/files\/p\/image/); assert.match(text, /\/thread-files\/t\//);
  assert.equal(markdownMessage({ ...m, cancelled: true }), ""); assert.equal(markdownMessage({ ...m, activity: { kind: "tool", summary: "x", status: "completed" } }), "");
});

test("ZIP assembly produces a readable archive and cancellation during generation rejects cleanly", async () => {
  const zip = new JSZip(); zip.file("manifest.json", JSON.stringify({ format: "youhaness-backup", version: 1 })); zip.file("messages/t.jsonl", '{"id":"m"}\n');
  const blob = await zipBlob(zip, new AbortController().signal);
  const restored = await JSZip.loadAsync(await blob.arrayBuffer()); assert.equal(JSON.parse(await restored.file("manifest.json")!.async("string")).version, 1); assert.equal(await restored.file("messages/t.jsonl")!.async("string"), '{"id":"m"}\n');
  const ctl = new AbortController(); const generating = {
    generateInternalStream(options: any) { const stream = zip.generateInternalStream(options); stream.on("data", () => ctl.abort()); return stream; },
  } as Pick<JSZip, "generateInternalStream">;
  await assert.rejects(zipBlob(generating, ctl.signal), /abort/i);
  await assert.rejects(zipBlob(zip, ctl.signal), /abort/i);
});
