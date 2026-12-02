import { fromBase64url } from "../../../../packages/core/src/phone/protocol.ts";
import type { PhoneLink } from "./link.ts";

export const installed = () => matchMedia("(display-mode: standalone)").matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true;
export const ios = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
export const canPush = () => typeof Notification !== "undefined" && "PushManager" in window
  && "serviceWorker" in navigator && (!ios() || installed());

export async function registerPush(link: PhoneLink, ask: boolean): Promise<boolean> {
  if (!canPush() || !link.vapid) return false;
  if (ask && Notification.permission === "default") await Notification.requestPermission();
  if (Notification.permission !== "granted") return false;
  const base = import.meta.env.BASE_URL;
  const registration = await navigator.serviceWorker.register(`${base}remote-sw.js?push`, { scope: `${base}push/${link.pair.pcId}/` });
  if (!registration.active) await new Promise<void>((resolve, reject) => {
    const worker = registration.installing ?? registration.waiting;
    if (!worker) { reject(new Error("worker")); return; }
    const changed = () => {
      if (worker.state === "activated") { worker.removeEventListener("statechange", changed); resolve(); }
      if (worker.state === "redundant") { worker.removeEventListener("statechange", changed); reject(new Error("worker")); }
    };
    worker.addEventListener("statechange", changed);
    changed();
  });
  const key = fromBase64url(link.vapid);
  let subscription = await registration.pushManager.getSubscription();
  const former = subscription?.options.applicationServerKey;
  if (subscription && former && (former.byteLength !== key.byteLength || !new Uint8Array(former).every((byte, i) => byte === key[i]))) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await link.send({ t: "push", subscription: subscription.toJSON() });
  return true;
}
