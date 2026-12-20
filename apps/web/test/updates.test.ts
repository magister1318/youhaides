import assert from "node:assert/strict";
import test from "node:test";
import { BUSY_SELECTOR, watchUpdates } from "../src/updates.ts";

test("resume checks coalesce, skip hidden or offline pages, never reload on first install and wait for a safe moment", async (t) => {
  let updates = 0;
  let reloads = 0;
  let busy = false;
  let selector = "";
  let retry: (() => void) | undefined;
  const win = Object.assign(new EventTarget(), {
    clearTimeout() { retry = undefined; },
    setTimeout(fn: () => void, ms: number) { assert.equal(ms, 2000); retry = fn; return 1; },
  });
  const doc = Object.assign(new EventTarget(), { hidden: true, querySelector: (s: string) => { selector = s; return busy ? {} : null; } });
  const network = { onLine: true };
  const globals = { window: win, document: doc, navigator: network, location: { reload() { reloads++; } } };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const registrations: unknown[] = [];
  let release: (() => void) | undefined;
  const sw = Object.assign(new EventTarget(), {
    controller: null as object | null,
    async register(...args: unknown[]) { registrations.push(args); },
    async getRegistration() {
      return {
        update: () => {
          updates++;
          // The first check fails (a network still reconnecting); the second waits so others coalesce.
          if (updates === 1) return Promise.reject(new Error("offline"));
          if (updates === 2) return new Promise<void>((resolve) => { release = resolve; });
          return Promise.resolve();
        },
      };
    },
  });
  const activate = () => {
    sw.controller = {};
    sw.dispatchEvent(new Event("controllerchange"));
  };
  const visible = () => doc.dispatchEvent(new Event("visibilitychange"));
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  watchUpdates(sw as unknown as ServiceWorkerContainer, "/app/remote-sw.js");
  assert.deepEqual(registrations, [["/app/remote-sw.js", { updateViaCache: "none" }]]);

  // Hidden: nothing happens.
  visible();
  await tick();
  assert.equal(updates, 0);

  // The first install takes control: no reload.
  doc.hidden = false;
  activate();
  assert.equal(reloads, 0);

  // Shown again: one check (it fails and is retried on the next resume).
  visible();
  await tick();
  assert.equal(updates, 1);

  // Visible, online and restored from the cache at once: one check.
  visible();
  win.dispatchEvent(new Event("online"));
  win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await tick();
  assert.equal(updates, 2);
  release!();
  await tick();

  // A pageshow that is not from the cache does nothing.
  win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
  await tick();
  assert.equal(updates, 2);

  // Offline: no check.
  network.onLine = false;
  visible();
  await tick();
  assert.equal(updates, 2);
  network.onLine = true;

  // A new worker while hidden waits until the page is visible.
  doc.hidden = true;
  activate();
  assert.equal(reloads, 0);

  // Visible but a draft, dialog or focused field: retry every 2 s.
  doc.hidden = false;
  busy = true;
  visible();
  await tick();
  assert.equal(reloads, 0);
  assert.equal(selector, BUSY_SELECTOR);
  assert.match(selector, /data-defer-update/);
  assert.ok(retry);
  retry!();
  assert.equal(reloads, 0);
  busy = false;
  retry!();
  assert.equal(reloads, 1);

  // Once reloading, nothing else reloads again.
  activate();
  visible();
  await tick();
  assert.equal(reloads, 1);
});
