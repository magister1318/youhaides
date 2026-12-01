import { useState, useSyncExternalStore } from "react";

/**
 * What the person typed but hasn't sent, per thread, kept on this device so switching threads
 * or reloading the page doesn't lose it.
 */
const KEY = "youhaness.drafts";
const LIMIT = 20_000;

let drafts: Record<string, string> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
})();
const listeners = new Set<() => void>();
let saving: ReturnType<typeof setTimeout> | null = null;

function save(): void {
  if (saving) return;
  saving = setTimeout(() => {
    saving = null;
    try {
      localStorage.setItem(KEY, JSON.stringify(drafts));
    } catch {
      // Storage may be full or blocked; the draft still lives for this page.
    }
  }, 300);
}

export function setDraft(threadId: string, text: string): void {
  const next = { ...drafts };
  if (text) next[threadId] = text.slice(0, LIMIT);
  else delete next[threadId];
  drafts = next;
  save();
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** A thread's draft and its setter; with no thread id, a draft that lives only in this component. */
export function useDraft(threadId: string | null): [string, (text: string) => void] {
  const kept = useSyncExternalStore(subscribe, () => (threadId ? (drafts[threadId] ?? "") : ""));
  const [local, setLocal] = useState("");
  return threadId ? [kept, (t) => setDraft(threadId, t)] : [local, setLocal];
}

/** Put a sent message back in its thread's composer to change and send again. */
export function editAgain(threadId: string, text: string): void {
  setDraft(threadId, text);
  window.dispatchEvent(new CustomEvent("youhaness:focus-composer", { detail: threadId }));
}
