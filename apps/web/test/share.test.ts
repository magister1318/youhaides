import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { loadShare, removeShare, SHARE_PREFIX, startupIntent } from "../src/share.ts";

function storage(failFile = false) {
  const entries = new Map<string, Response>();
  const keyOf = (key: string | Request) => new URL(typeof key === "string" ? key : key.url, "https://youhaness.test").href;
  const cache = {
    async put(key: string | Request, value: Response) {
      if (failFile && keyOf(key).endsWith("/1")) throw new Error("quota");
      entries.set(keyOf(key), value.clone());
    },
    async match(key: string | Request) { return entries.get(keyOf(key))?.clone(); },
    async keys() { return [...entries.keys()].map((key) => new Request(key)); },
    async delete(key: string | Request) { return entries.delete(keyOf(key)); },
  };
  return { cache, entries, caches: { open: async () => cache } };
}

async function worker(stored: ReturnType<typeof storage>) {
  const handlers = new Map<string, (event: any) => void>();
  const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  vm.runInNewContext(source, {
    self: { location: { origin: "https://youhaness.test" }, addEventListener: (event: string, callback: (event: any) => void) => handlers.set(event, callback) },
    caches: stored.caches, crypto, Response, URL, fetch,
  });
  return async (form: FormData) => {
    let response: Promise<Response> | undefined;
    handlers.get("fetch")!({ request: new Request("https://youhaness.test/share", { method: "POST", body: form }), respondWith(value: Promise<Response>) { response = value; } });
    assert.ok(response, "POST /share is handled before navigation fallback");
    return response!;
  };
}

test("shortcuts are read once without dropping unrelated query parameters or thread links", () => {
  assert.deepEqual(startupIntent("https://youhaness.test/?new=1&inbox=1&shared=1&share=abc&other=keep#thread=worker"), {
    instruction: true, board: false, digest: false, inbox: true, shared: true, shareId: "abc", cleanUrl: "/?other=keep#thread=worker",
  });
  assert.equal(startupIntent("https://youhaness.test/?new=0").instruction, false);
});

test("multipart share stores original files and text and redirects without contacting a server", async (t) => {
  const stored = storage();
  const receive = await worker(stored);
  const form = new FormData();
  form.set("title", "공유 제목"); form.set("text", "공유 본문");
  form.append("files", new File(["image bytes"], "chart.png", { type: "image/png" }));
  form.append("files", new File(["notes"], "notes.txt", { type: "text/plain" }));
  const response = await receive(form);
  assert.equal(response.status, 303);
  const redirect = new URL(response.headers.get("location")!);
  assert.equal(redirect.searchParams.get("shared"), "1");
  const id = redirect.searchParams.get("share")!;
  assert.ok(stored.entries.has(`https://youhaness.test${SHARE_PREFIX}${id}/meta`));
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { caches: stored.caches } });
  Object.defineProperty(globalThis, "caches", { configurable: true, value: stored.caches });
  t.after(() => {
    for (const [key, previous] of [["window", previousWindow], ["caches", previousCaches]] as const) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete (globalThis as any)[key];
    }
  });
  const draft = await loadShare(id);
  assert.equal(draft!.title, "공유 제목");
  assert.equal(draft!.text, "공유 본문");
  assert.deepEqual(draft!.files.map((f) => [f.name, f.type]), [["chart.png", "image/png"], ["notes.txt", "text/plain"]]);
  assert.equal(await draft!.files[0]!.text(), "image bytes");
  assert.equal((await loadShare())!.id, id, "a cancelled share can be recovered after a reload");
  await removeShare(id);
  assert.equal(stored.entries.size, 0);
});

test("text-only shares also work and failed storage leaves no partial share", async () => {
  const stored = storage();
  const text = new FormData(); text.set("text", "https://example.test");
  assert.equal((await (await worker(stored))(text)).status, 303);
  const failed = storage(true);
  const files = new FormData(); files.append("files", new File(["1"], "one.txt")); files.append("files", new File(["2"], "two.txt"));
  const response = await (await worker(failed))(files);
  assert.equal(response.status, 507);
  assert.equal(failed.entries.size, 0);
});
