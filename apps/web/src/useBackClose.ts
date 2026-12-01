import { useEffect, useRef } from "react";
import { BACK_KEY, createBackStack } from "./backStack.ts";
import { useNarrow } from "./panes.ts";

let stack: ReturnType<typeof createBackStack> | undefined;
function backStack() {
  if (!stack) {
    // A reload has no mounted sheets yet; retain the URL (including thread deep links).
    history.replaceState({ ...history.state, [BACK_KEY]: [] }, "");
    stack = createBackStack(history);
    window.addEventListener("popstate", () => stack!.pop());
  }
  return stack;
}

/** Button closes and browser closes share one registration, including unmounts and replacements. */
export function useBackClose(open: boolean, onClose: () => void | boolean): void {
  const narrow = useNarrow();
  const id = useRef<string>();
  if (!id.current) id.current = crypto.randomUUID();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (open && narrow) return backStack().add(id.current!, () => close.current());
  }, [open, narrow]);
}
