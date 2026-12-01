import type { Orchestrator } from "./orchestrator.ts";
import type { ThreadState, UiEvent } from "./types.ts";

/** The desktop receives local notifications over its child process pipe. */
export function forwardDesktopEvents(orch: Orchestrator): void {
  const snapshot = orch.snapshot();
  const states = new Map(snapshot.threads.map((thread) => [thread.id, thread.state]));
  const approvals = new Set(snapshot.approvals.map((approval) => approval.id));
  const decisions = new Set(snapshot.decisions.filter((decision) => decision.chosen === null && !decision.answer && !decision.withdrawn).map((decision) => decision.id));
  const labels: Partial<Record<ThreadState, string>> = { done: "완료", failed: "실패", blocked: "확인 필요", review: "검토 대기" };
  const latestReply = new Map<string, string>();
  const emit = (kind: string, data: unknown) => console.log(`@@youhaness-${kind} ${JSON.stringify(data)}`);
  const notify = (title: string, body: string, thread: string) => emit("notification", { title, body: body.slice(0, 200), thread });
  const waiting = () => emit("waiting", approvals.size + decisions.size);

  orch.on("event", (event: UiEvent) => {
    if (event.type === "thread") {
      const t = event.thread;
      const before = states.get(t.id);
      states.set(t.id, t.state);
      if (t.kind !== "worker" || before === t.state) return;
      const status = labels[t.state];
      if (status) notify(`${status}: ${t.title}`, orch.store.project(t.projectId)?.name ?? "유하네스", t.id);
    } else if (event.type === "threadRemoved") {
      states.delete(event.id);
      latestReply.delete(event.id);
    } else if (event.type === "approval") {
      const a = event.approval;
      if (approvals.has(a.id)) return;
      approvals.add(a.id);
      waiting();
      notify("승인이 필요합니다", a.summary, a.threadId);
    } else if (event.type === "approvalResolved") {
      if (approvals.delete(event.id)) waiting();
    } else if (event.type === "decision") {
      const d = event.decision;
      if (d.chosen !== null || d.answer || d.withdrawn) {
        if (decisions.delete(d.id)) waiting();
      } else if (!decisions.has(d.id)) {
        decisions.add(d.id);
        waiting();
        notify("결정이 필요합니다", d.question, d.threadId);
      }
    } else if (event.type === "message") {
      const m = event.message;
      if (m.author !== "coordinator" || m.partial || latestReply.get(m.threadId) === m.id) return;
      const thread = orch.store.thread(m.threadId);
      if (thread?.kind !== "coordinator") return;
      latestReply.set(m.threadId, m.id);
      notify(`코디네이터: ${orch.store.project(thread.projectId)?.name ?? "유하네스"}`, m.text.replace(/\s+/g, " "), m.threadId);
    }
  });
  waiting();
}
