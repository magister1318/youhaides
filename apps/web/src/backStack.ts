export const BACK_KEY = "youhaness.sheets";

interface HistoryPort {
  state: Record<string, unknown> | null;
  pushState(state: unknown, unused: string): void;
  replaceState(state: unknown, unused: string): void;
  go(delta: number): void;
}

/** One owner for history: nested sheets must not each react to the same popstate. */
export function createBackStack(history: HistoryPort, schedule: (run: () => void) => void = queueMicrotask) {
  const active = new Map<string, () => unknown>();
  let queued = false;
  let travelling = false;
  const read = (): string[] => {
    const ids = history.state?.[BACK_KEY];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  };
  const state = (ids: string[]) => ({ ...history.state, [BACK_KEY]: ids });
  const sync = () => {
    queued = false;
    if (travelling) return;
    const current = read();
    const wanted = [...active.keys()];
    let common = 0;
    while (common < current.length && current[common] === wanted[common]) common++;
    if (current.length > common) {
      travelling = true;
      history.go(common - current.length);
      return;
    }
    for (let i = common; i < wanted.length; i++) history.pushState(state(wanted.slice(0, i + 1)), "");
  };
  const requestSync = () => {
    if (!queued) (queued = true, schedule(sync));
  };
  return {
    add(id: string, close: () => unknown) {
      active.set(id, close);
      requestSync();
      return () => {
        active.delete(id);
        requestSync();
      };
    },
    pop() {
      if (travelling) {
        travelling = false;
        requestSync();
        return;
      }
      const kept = read();
      for (const [id, close] of [...active].reverse()) {
        if (kept.includes(id)) continue;
        // A dirty editor can ask for confirmation and remain the owner of its history slot.
        if (close() === false) break;
        active.delete(id);
      }
      // Forward navigation never resurrects a closed sheet.
      history.replaceState(state([...active.keys()].filter((id) => kept.includes(id))), "");
      // Recreate any vetoed entries; overwriting the previous entry would exhaust Back
      // after repeated discard/cancel cycles and eventually bypass the editor entirely.
      requestSync();
    },
  };
}
