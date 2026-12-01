// Local web app installation and share target.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Pages load from the network. When the local app cannot be reached, the page is a notice that
// tries again by itself instead of the browser's error page.
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin === self.location.origin && url.pathname === "/share" && e.request.method === "POST") {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "content-type": "text/html; charset=utf-8" } })));
});

async function receiveShare(request) {
  const cache = await caches.open("youhaness-shares-v1");
  const id = crypto.randomUUID();
  const prefix = `/__youhaness_share__/${id}/`;
  try {
    const form = await request.formData();
    const files = form.getAll("files").filter((value) => typeof value !== "string");
    for (const [i, file] of files.entries()) await cache.put(prefix + i, new Response(file, { headers: { "content-type": file.type || "application/octet-stream" } }));
    // Commit metadata last so the app never sees a partially stored share.
    await cache.put(prefix + "meta", new Response(JSON.stringify({
      id, title: String(form.get("title") || ""), text: String(form.get("text") || ""),
      files: files.map((file) => ({ name: file.name, type: file.type, lastModified: file.lastModified })),
    }), { headers: { "content-type": "application/json" } }));
    return Response.redirect(`${self.location.origin}/?shared=1&share=${id}`, 303);
  } catch {
    for (const key of await cache.keys()) if (new URL(key.url).pathname.startsWith(prefix)) await cache.delete(key);
    return new Response("공유한 내용을 저장하지 못했습니다. 저장 공간을 확인하고 다시 공유해 주세요.", { status: 507, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
}

const OFFLINE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>유하네스 · 연결 안 됨</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.6 "Pretendard", system-ui, sans-serif; background: #f6f7f6; color: #1d2421; }
@media (prefers-color-scheme: dark) { body { background: #161a19; color: #e4e9e7; } p { color: #9aa5a1 !important; } }
main { max-width: 420px; padding: 24px; text-align: center; }
h1 { font-size: 18px; margin: 0 0 8px; }
p { color: #5f6b67; margin: 0 0 18px; }
button { font: inherit; border: 0; border-radius: 8px; padding: 8px 16px; background: #f26b1d; color: #0a1c4a; cursor: pointer; }
</style>
<main><h1>유하네스를 열 수 없습니다</h1><p>이 PC에서 유하네스를 시작해 주세요. 실행되면 저절로 다시 열립니다.</p><button onclick="location.reload()">다시 시도</button></main>
<script>
setInterval(() => fetch("/health", { cache: "no-store" }).then((r) => r.ok && location.reload()).catch(() => {}), 5000);
addEventListener("online", () => location.reload());
</script>`;

