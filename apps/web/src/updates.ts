/**
 * Keeps the phone app current. Each build stamps its service worker with a hash (vite.config.ts),
 * so a deploy changes the worker's bytes. When the app comes back (shown again, restored from the
 * back/forward cache, or back online) it asks for an update; once a new worker takes over, the page
 * reloads only when that loses nothing: visible, online, no dialog open, no field focused and no
 * unsent draft (`data-defer-update`). Otherwise it tries again every 2 seconds.
 *
 * Installed once at startup, outside React.
 */
export const RETRY_MS = 2000;

/** What would be lost by reloading now. */
export const BUSY_SELECTOR = '[data-defer-update], [role="dialog"], dialog[open], textarea:focus, input:focus, select:focus, [contenteditable="true"]:focus';

export function watchUpdates(sw: ServiceWorkerContainer, url: string): void {
  let controller = sw.controller;
  let pending = false;
  let reloading = false;
  let checking = false;
  let retry: number | undefined;

  function refresh() {
    window.clearTimeout(retry);
    if (!pending || reloading || document.hidden || !navigator.onLine) return;
    if (document.querySelector(BUSY_SELECTOR)) {
      retry = window.setTimeout(refresh, RETRY_MS);
      return;
    }
    reloading = true;
    location.reload();
  }

  function changed() {
    const next = sw.controller;
    if (!next || next === controller) return;
    // The first install also takes control (clients.claim); only a replacement is an update.
    if (controller) pending = true;
    controller = next;
    refresh();
  }

  async function resume() {
    if (document.hidden || !navigator.onLine || reloading) return;
    if (sw.controller && sw.controller !== controller) changed();
    if (pending) return refresh();
    // Several resume events at once (visible + online) make one check.
    if (checking) return;
    checking = true;
    try {
      const registration = await sw.getRegistration(url);
      if (registration) await registration.update();
      else await register();
    } catch {
      // A phone network may still be reconnecting; the next resume tries again.
    } finally {
      checking = false;
    }
  }

  const register = () => sw.register(url, { updateViaCache: "none" });
  sw.addEventListener("controllerchange", changed);
  document.addEventListener("visibilitychange", () => void resume());
  window.addEventListener("pageshow", (event) => { if ((event as PageTransitionEvent).persisted) void resume(); });
  window.addEventListener("online", () => void resume());
  void register().catch(() => {});
}
