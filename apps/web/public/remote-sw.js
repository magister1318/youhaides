const base = new URL(self.location.href);
base.pathname = base.pathname.replace(/[^/]+$/, "");
base.search = "";
const pushOnly = new URL(self.location.href).searchParams.has("push");
const cacheName = `youhaness-phone-shell:${base.pathname}`;
const prefixes = /^\/(?:api|ws|files|thread-files|shared-files|health)(?:\/|$)/;

self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => {
  if (!pushOnly) event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  if (pushOnly) return;
  const url = new URL(event.request.url);
  if (url.origin !== base.origin) return;
  const scoped = url.pathname.startsWith(base.pathname + "_tunnel/")
    ? /^([\w-]{22})(\/.*)$/.exec(url.pathname.slice(base.pathname.length + 8)) : null;
  const path = scoped?.[2] ?? url.pathname;
  if (prefixes.test(path)) {
    event.respondWith(relay(event, scoped?.[1], path + url.search));
    return;
  }
  if (event.request.method !== "GET" || !url.pathname.startsWith(base.pathname)) return;
  if (event.request.mode === "navigate" || /\/assets\//.test(url.pathname)) {
    event.respondWith(shell(event.request, event.request.mode === "navigate" ? base.href : url.href));
  }
});

async function shell(request, key) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request, { cache: "no-cache" });
    if (response.ok) await cache.put(key, response.clone()).catch(() => {});
    return response;
  } catch {
    return await cache.match(key) || Response.error();
  }
}

async function relay(event, pcId, path) {
  const origin = event.clientId && await self.clients.get(event.clientId);
  const clients = origin ? [origin] : (await self.clients.matchAll({ type: "window" })).filter((client) => client.url.startsWith(base.href));
  for (const client of clients) {
    const response = await fromPage(client, event.request, pcId, path).catch(() => null);
    if (response) return response;
  }
  return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
}

function fromPage(client, request, pcId, path) {
  const channel = new MessageChannel();
  const port = channel.port1;
  return new Promise((resolve) => {
    let controller;
    let closed = false;
    const finish = (tellPage) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      request.signal.removeEventListener("abort", abort);
      if (tellPage) port.postMessage("cancel");
      port.close();
    };
    const abort = () => {
      if (controller) controller.error(new Error("connection closed"));
      else resolve(null);
      finish(true);
    };
    let timer;
    const renew = () => { clearTimeout(timer); timer = setTimeout(abort, 120_000); };
    renew();
    request.signal.addEventListener("abort", abort, { once: true });
    port.onmessage = ({ data }) => {
      renew();
      if (data.type === "response") {
        const body = data.body ? new ReadableStream({
          start(value) { controller = value; },
          pull() { port.postMessage("pull"); },
          cancel() { finish(true); },
        }) : null;
        const headers = new Headers(data.headers);
        headers.set("cache-control", "no-store");
        headers.set("x-content-type-options", "nosniff");
        if (!path.startsWith("/api/")) headers.set("content-security-policy", "sandbox; default-src 'none'");
        resolve(new Response(body, { status: data.status, headers }));
        if (!body) finish(false);
      } else if (data.type === "chunk") {
        controller?.enqueue(data.value);
      } else if (data.type === "end") {
        controller?.close();
        finish(false);
      } else {
        abort();
      }
    };
    client.postMessage({ type: "phone-fetch", pcId, path, method: request.method, headers: [...request.headers] }, [channel.port2]);
  });
}

self.addEventListener("push", (event) => {
  let data;
  try { data = event.data?.json(); } catch { return; }
  if (typeof data?.title !== "string") return;
  event.waitUntil(self.registration.showNotification(data.title, {
    body: typeof data.body === "string" ? data.body : "",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    icon: new URL("icons/icon-192.png", base).href,
    data: { url: data.url },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    let target = base;
    try {
      const url = new URL(event.notification.data.url, base);
      if (url.origin === base.origin && url.pathname === base.pathname) target = url;
    } catch {}
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const page = pages.find((client) => client.url.startsWith(base.href));
    if (page) {
      await page.focus();
      page.postMessage({ type: "phone-open", pc: target.searchParams.get("pc"), thread: target.searchParams.get("thread") });
    } else await self.clients.openWindow(target.href);
  })());
});
