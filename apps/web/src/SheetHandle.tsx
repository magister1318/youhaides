import { useRef } from "react";

/** The grip of a bottom sheet: drag it down to close; a short drag springs back. */
export function SheetHandle({ onClose }: { onClose: () => void }) {
  const drag = useRef<{ y: number; sheet: HTMLElement } | null>(null);
  const reset = (sheet: HTMLElement) => { sheet.style.transform = ""; sheet.style.transition = ""; };
  return (
    <div className="sheet-handle" aria-hidden
      onPointerDown={(e) => {
        const sheet = e.currentTarget.closest<HTMLElement>("[role=dialog]");
        if (!sheet) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        sheet.style.transition = "none";
        drag.current = { y: e.clientY, sheet };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) d.sheet.style.transform = `translateY(${Math.max(0, e.clientY - d.y)}px)`;
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        const moved = e.clientY - d.y;
        reset(d.sheet);
        if (moved > Math.min(120, d.sheet.offsetHeight / 4)) onClose();
      }}
      onPointerCancel={() => { if (drag.current) reset(drag.current.sheet); drag.current = null; }}>
      <span />
    </div>
  );
}
