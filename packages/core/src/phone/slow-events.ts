import type { UiEvent } from "../types.ts";

/** Keep the latest complete view of an item, while preserving distinct approvals and replies. */
export class SlowEvents {
  private keyed = new Map<string, UiEvent>();
  private ordered: UiEvent[] = [];
  get pending() { return this.keyed.size + this.ordered.length; }

  push(event: UiEvent) {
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
  }

  drain(): UiEvent[] {
    const events = this.ordered.concat([...this.keyed.values()]);
    this.ordered = [];
    this.keyed.clear();
    return events;
  }
}
