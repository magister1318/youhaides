// ADE's service worker: makes the site installable and shows phone notifications.
// Pushes carry no payload; on a push it asks the hub what happened.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Pages load from the network. When the hub cannot be reached, the page is a notice that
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
  const cache = await caches.open("ade-shares-v1");
  const id = crypto.randomUUID();
  const prefix = `/__ade_share__/${id}/`;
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

const OFFLINE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>ADE · 연결 안 됨</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 15px/1.6 "Pretendard", system-ui, sans-serif; background: #f6f7f6; color: #1d2421; }
@media (prefers-color-scheme: dark) { body { background: #161a19; color: #e4e9e7; } p { color: #9aa5a1 !important; } }
main { max-width: 420px; padding: 24px; text-align: center; }
h1 { font-size: 18px; margin: 0 0 8px; }
p { color: #5f6b67; margin: 0 0 18px; }
button { font: inherit; border: 0; border-radius: 8px; padding: 8px 16px; background: #0f8a76; color: #fff; cursor: pointer; }
</style>
<main><h1>ADE 허브에 연결할 수 없습니다</h1><p>인터넷 연결을 확인해 주세요. 연결되면 저절로 다시 열립니다. 이 PC에서 하던 작업은 그대로 이어집니다.</p><button onclick="location.reload()">다시 시도</button></main>
<script>
setInterval(() => fetch("/api/session", { cache: "no-store" }).then((r) => r.ok && location.reload()).catch(() => {}), 5000);
addEventListener("online", () => location.reload());
</script>`;

self.addEventListener("push", (e) => {
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // Someone is looking at ADE right now: the page tells them itself.
      if (open.some((c) => c.focused && c.visibilityState === "visible")) return;
      let notices = [];
      try {
        const r = await fetch("/api/push/pending", { credentials: "same-origin", cache: "no-store" });
        if (r.ok) notices = (await r.json()).notices ?? [];
      } catch {}
      const shown = new Set((await self.registration.getNotifications()).map((n) => `${n.tag}|${n.title}`));
      const fresh = notices.filter((n) => !shown.has(`${n.threadId}|${n.title}`)).slice(-3);
      if (!fresh.length) {
        if (!notices.length) await self.registration.showNotification("ADE", { body: "확인할 일이 있습니다.", icon: "/icon-192.png", tag: "ade" });
        return;
      }
      for (const n of fresh) {
        await self.registration.showNotification(n.title, { body: n.body, tag: n.threadId || n.url || "ade", icon: "/icon-192.png", badge: "/icon-192.png", data: { threadId: n.threadId, url: n.url } });
      }
    })(),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const threadId = e.notification.data?.threadId;
  const target = e.notification.data?.url;
  e.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const page = open[0];
      if (page) {
        await page.focus();
        if (threadId) page.postMessage({ type: "open-thread", threadId });
        else if (target) await page.navigate(target);
        return;
      }
      await self.clients.openWindow(threadId ? `/#thread=${threadId}` : target || "/");
    })(),
  );
});
