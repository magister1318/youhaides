/**
 * The installed app and phone notifications. The service worker is registered on the hub's
 * site (not the desktop app, which has Windows notifications); push needs the hub.
 */
const desktop = () => !!(window as { __TAURI__?: unknown }).__TAURI__;
const supported = () => "serviceWorker" in navigator && "PushManager" in window && !desktop();

export function registerServiceWorker(): void {
  // The desktop app registers it too: it shows a notice when the hub cannot be reached.
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
  // A click on a notification while ADE is open: open that thread.
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data?.type === "open-thread") window.dispatchEvent(new CustomEvent("ade-open-thread", { detail: e.data.threadId }));
  });
}

const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export type PushState = "unsupported" | "off" | "on" | "denied";

export async function pushState(): Promise<PushState> {
  if (!supported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ? "on" : "off";
}

/** Asks for permission if needed and subscribes this device; the hub keeps the endpoint. */
export async function enablePush(): Promise<PushState> {
  if (!supported()) return "unsupported";
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const { key } = (await (await fetch("/api/push/key")).json()) as { key: string };
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(key) }));
  await post("/api/push/subscribe", { endpoint: sub.endpoint });
  return "on";
}

export async function disablePush(): Promise<PushState> {
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (sub) {
    await post("/api/push/unsubscribe", { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  return "off";
}

const post = (path: string, body: unknown) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** The thread a notification asked to open when it started the app (/#thread=…), once. */
export function takeThreadFromUrl(): string | null {
  const id = /thread=([\w-]+)/.exec(location.hash)?.[1] ?? null;
  if (id) history.replaceState(history.state, "", location.pathname + location.search);
  return id;
}
