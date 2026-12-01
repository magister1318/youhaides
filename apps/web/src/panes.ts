import { useCallback, useEffect, useState } from "react";

const KEY = "youhaness.paneWidths";
const DEFAULTS = { left: 260, right: 300, thread: 520, leftOpen: true, rightOpen: true };
/** "right" is the thread list; "thread" is the right pane while a thread is open in it. */
const LIMITS = { left: [160, 640], right: [200, 1600], thread: [280, 1600] } as const;
/** The project chat never gets narrower than this. */
export const CENTER_MIN = 200;
/** In a small window the right pane gives up width first, down to its own minimum, so the chat keeps this much. */
export const CENTER_COMFORT = 360;
export const RIGHT_MIN = { right: LIMITS.right[0], thread: LIMITS.thread[0] } as const;

type Side = keyof typeof LIMITS;
type Layout = typeof DEFAULTS;

function load(): Layout {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

/** Draggable, collapsible widths for the sidebar and the right pane, remembered across reloads. */
export function usePaneWidths() {
  const [layout, setLayout] = useState(load);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(layout));
    } catch {
      // Storage can be unavailable; the layout then resets on reload.
    }
  }, [layout]);

  const startDrag = useCallback(
    (side: Side, otherWidth = 0) => (e: React.PointerEvent) => {
      e.preventDefault();
      const startX = e.clientX;
      const start = layout[side];
      const [min, limit] = LIMITS[side];
      // Leave the center at least CENTER_MIN wide.
      const max = Math.max(min, Math.min(limit, window.innerWidth - otherWidth - CENTER_MIN - 2));
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const next = Math.min(max, Math.max(min, side === "left" ? start + dx : start - dx));
        setLayout((l) => ({ ...l, [side]: next }));
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        document.body.classList.remove("resizing");
      };
      document.body.classList.add("resizing");
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [layout],
  );

  const reset = useCallback(() => setLayout((l) => ({ ...DEFAULTS, leftOpen: l.leftOpen, rightOpen: l.rightOpen })), []);
  const toggle = useCallback((which: "leftOpen" | "rightOpen", open?: boolean) => setLayout((l) => ({ ...l, [which]: open ?? !l[which] })), []);
  return { ...layout, startDrag, reset, toggle };
}

/** A phone-sized window: one pane at a time. */
export function useNarrow(): boolean {
  const query = "(max-width: 760px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}
