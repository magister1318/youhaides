import type { Decision, Message } from "../../../packages/core/src/types.ts";
import { formatDate } from "./i18n/index.ts";

export type Item =
  | { kind: "msg"; ts: number; m: Message }
  | { kind: "tools"; ts: number; ms: Message[] }
  | { kind: "cards"; ts: number; ms: Message[] }
  | { kind: "decision"; ts: number; d: Decision };

/** Messages, decision cards and grouped tool activity of one thread, in time order. */
export function buildItems(messages: Message[], decisions: Decision[], quiet: boolean): Item[] {
  const items: Item[] = [];
  // A notice that repeats right away shows once, with a count and the latest time.
  const notices = new Map<string, { count: number; item: Message }>();
  for (let m of messages) {
    if (m.author === "system" && m.notice && !m.activity) {
      const key = m.notice + "\n" + m.text, prev = notices.get(key);
      if (prev) {
        prev.item.text = `${m.text} ×${++prev.count} · ${formatDate(m.ts, { timeStyle: "medium" })}`;
        continue;
      }
      m = { ...m };
      notices.set(key, { count: 1, item: m });
    } else notices.clear();
    const last = items.at(-1);
    if (m.activity) {
      // The project chat shows what the coordinator said and started, not how it looked things up.
      if (quiet) continue;
      if (last?.kind === "tools") last.ms.push(m);
      else items.push({ kind: "tools", ts: m.ts, ms: [m] });
    } else if (m.threadRef) {
      // Threads started together sit together, like one list.
      if (last?.kind === "cards") last.ms.push(m);
      else items.push({ kind: "cards", ts: m.ts, ms: [m] });
    } else items.push({ kind: "msg", ts: m.ts, m });
  }
  for (const d of decisions) items.push({ kind: "decision", ts: d.createdAt, d });
  return items.sort((a, b) => a.ts - b.ts);
}

