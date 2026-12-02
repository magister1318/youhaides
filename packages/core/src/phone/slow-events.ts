import type { Thread, UiEvent } from "../types.ts";

/** Keep the latest complete view of an item, while preserving distinct approvals and replies. */
export class SlowEvents {
  private keyed = new Map<string, UiEvent>();
  private ordered: UiEvent[] = [];
  private turns = new Map<string, string>();
  constructor(threads: readonly Thread[] = []) {
    for (const thread of threads) if (thread.activeTurnId) this.turns.set(thread.id, thread.activeTurnId);
  }
  get pending() { return this.keyed.size + this.ordered.length; }
  get streaming() { return this.turns.size > 0; }

  push(event: UiEvent) {
    let urgent = event.type === "approval" || event.type === "approvalResolved" || event.type === "decision";
    if (event.type === "thread") {
      const { id, activeTurnId } = event.thread;
      urgent = this.turns.get(id) !== (activeTurnId ?? undefined);
      if (activeTurnId) this.turns.set(id, activeTurnId);
      else this.turns.delete(id);
    } else if (event.type === "threadRemoved") this.turns.delete(event.id);
    else if (event.type === "snapshot") {
      const turns = new Map(event.snapshot.threads.filter((thread) => !!thread.activeTurnId).map((thread) => [thread.id, thread.activeTurnId!]));
      urgent = [...this.turns].some(([id, turn]) => turns.get(id) !== turn)
        || [...turns].some(([id, turn]) => this.turns.get(id) !== turn);
      this.turns = turns;
    }
    const key = event.type === "message" ? `message:${event.message.id}`
      : event.type === "thread" ? `thread:${event.thread.id}`
      : event.type === "project" ? `project:${event.project.id}`
      : event.type === "runner" ? `runner:${event.runner.id}`
      : ["preferences", "codexStatus", "savedPrompts"].includes(event.type) ? event.type : undefined;
    if (key) this.keyed.set(key, event);
    else {
      // Removal and full snapshots must stay in order relative to the preceding updates.
      this.ordered.push(...this.keyed.values(), event);
      this.keyed.clear();
    }
    return urgent;
  }

  drain(): UiEvent[] {
    const events = this.ordered.concat([...this.keyed.values()]);
    this.ordered = [];
    this.keyed.clear();
    return events;
  }
}
