import type { Orchestrator } from "./orchestrator.ts";
import { t } from "./i18n.ts";
import type { NotificationKind } from "./preferences.ts";
import type { DesktopNotice, Thread, UiEvent } from "./types.ts";

const labels = {
  approval: ["desktop-events.approval_required", "desktop.notice_approval_body"],
  decision: ["desktop-events.decision_required", "desktop.notice_decision_body"],
  done: ["desktop-events.done", "desktop.notice_done_body"],
  failed: ["desktop-events.failed", "desktop.notice_failed_body"],
} as const;

/** Only static copy is sent to the OS. Chat, tool arguments and project names can carry secrets. */
export function forwardDesktopEvents(orch: Orchestrator, write?: (line: string) => void): void {
  const snapshot = orch.snapshot();
  const states = new Map(snapshot.threads.map((thread) => [thread.id, thread.state]));
  const approvals = new Set(snapshot.approvals.map((approval) => approval.id));
  const decisions = new Set(snapshot.decisions.filter((d) => d.chosen === null && !d.answer && !d.withdrawn).map((d) => d.id));
  const completed = new Set<string>();
  const routineReported = new Set<string>();
  const focused = new Map<object, string>();
  orch.on("noticeFocus", (owner: object, thread: string | null) => {
    if (thread) focused.set(owner, thread);
    else focused.delete(owner);
  });

  const emit = (notice: DesktopNotice) => {
    write?.(`@@youhaness-notification ${JSON.stringify(notice)}`);
    orch.emit("event", { type: "desktopNotice", notice });
  };
  const notify = (kind: NotificationKind, thread: string, routine = false) => {
    if (!orch.preferences.notifications[kind]) return;
    const [title, body] = labels[kind];
    const notice = { kind, title: t(routine ? "desktop.routine_done" : title), body: Array.from(t(body)).slice(0, 120).join(""), thread };
    orch.emit("phoneNotice", notice);
    if (![...focused.values()].includes(thread)) emit(notice);
  };
  const done = (thread: Thread) => {
    if (completed.has(thread.id)) return;
    completed.add(thread.id);
    const routine = !!thread.routineRun && !routineReported.has(thread.id);
    if (routine) routineReported.add(thread.id);
    notify("done", thread.id, routine);
  };
  const waiting = () => write?.(`@@youhaness-waiting ${approvals.size + decisions.size}`);

  orch.on("testNotification", () => emit({ kind: "test", title: t("desktop.notice_test_title"), body: t("desktop.notice_test_body"), thread: "" }));
  orch.on("workerTurnFinished", done);
  orch.on("event", (event: UiEvent) => {
    if (event.type === "thread") {
      const thread = event.thread;
      const before = states.get(thread.id);
      states.set(thread.id, thread.state);
      if (before === thread.state) return;
      if (thread.state === "working") completed.delete(thread.id);
      if (thread.state === "failed") notify("failed", thread.id);
      if (thread.kind === "worker" && (thread.state === "done" || thread.state === "review") && !thread.activeTurnId) done(thread);
    } else if (event.type === "threadRemoved") {
      states.delete(event.id);
      completed.delete(event.id);
      routineReported.delete(event.id);
    } else if (event.type === "approval") {
      const a = event.approval;
      if (approvals.has(a.id)) return;
      approvals.add(a.id);
      waiting();
      notify("approval", a.threadId);
    } else if (event.type === "approvalResolved") {
      if (approvals.delete(event.id)) waiting();
    } else if (event.type === "decision") {
      const d = event.decision;
      if (d.chosen !== null || d.answer || d.withdrawn) {
        if (decisions.delete(d.id)) waiting();
      } else if (!decisions.has(d.id)) {
        decisions.add(d.id);
        waiting();
        notify("decision", d.threadId);
      }
    }
  });
  waiting();
}
