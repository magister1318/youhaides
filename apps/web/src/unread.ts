import { useSyncExternalStore } from "react";
import type { Message } from "../../../packages/core/src/types.ts";

/**
 * Which thread replies this browser has seen: per thread, the time of the last message shown
 * while the thread was open. Kept per device in localStorage; a thread with a newer reply from
 * anyone but the person gets an unread dot.
 */
const KEY = "youhaness.seen";
let seen: Record<string, number> = load();
/** Replies from before this browser first kept track count as seen. */
const since: number = loadSince();
const listeners = new Set<() => void>();

function load(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

function loadSince(): number {
  try {
    const v = Number(localStorage.getItem(`${KEY}.since`));
    if (v) return v;
    const now = Date.now();
    localStorage.setItem(`${KEY}.since`, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

export function markSeen(threadId: string, ts: number): void {
  if ((seen[threadId] ?? 0) >= ts) return;
  seen = { ...seen, [threadId]: ts };
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    /* only the dots */
  }
  for (const l of listeners) l();
}

export const useSeen = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => seen,
  );

/** The newest reply in each thread (anything the person did not write), by thread id. */
export function lastReplies(messages: readonly Message[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of messages) if (m.author !== "user" && !m.partial && m.ts > (out.get(m.threadId) ?? 0)) out.set(m.threadId, m.ts);
  return out;
}

export function isUnread(threadId: string, replies: Map<string, number>, seenMap: Record<string, number>): boolean {
  const last = replies.get(threadId) ?? 0;
  return last > Math.max(seenMap[threadId] ?? 0, since);
}
