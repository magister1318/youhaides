import { t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import type { Snapshot, UiCommand } from "../../../packages/core/src/types.ts";
import { boardGroupLabel, boardRows, isOpenDecision, latestReply } from "./workspaceLogic.ts";
import { Ago } from "./ui.tsx";

export function StatusBoard({ open, onOpenChange, state, send, onSelect }: { open: boolean; onOpenChange: (v: boolean) => void; state: Snapshot; send: (cmd: UiCommand) => void; onSelect: (id: string) => void }) {
  const [project, setProject] = useState("");
  const [status, setStatus] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!open) return; setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, [open]);
  if (!open) return null;
  const selected = state.projects.some(p => p.id === project) ? project : "";
  const groups = boardRows(state, now, selected).filter(row=>row.threads.length>0);
  const filter = groups.some(row => row.group === status) ? status : "";
  const visible = filter ? groups.filter(row => row.group === filter) : groups;
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={translate("commandPalette.status_board")} className="dialog wide status-board" aria-describedby={undefined}>
    <div className="board-filters">
      <select aria-label={translate("savedPrompts.project")} value={selected} onChange={e => setProject(e.target.value)}>
        <option value="">{translate("savedPrompts.all_projects")}</option>
        {state.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <select aria-label={translate("statusBoard.status")} value={filter} onChange={e => setStatus(e.target.value)}>
        <option value="">{translate("library.all")} ({groups.reduce((n, row) => n + row.threads.length, 0)})</option>
        {groups.map(row => <option key={row.group} value={row.group}>{boardGroupLabel(row.group)} ({row.threads.length})</option>)}
      </select>
      {(selected || filter) && <button className="btn sm" onClick={() => { setProject(""); setStatus(""); }}>{translate("statusBoard.reset")}</button>}
    </div>
    {!visible.length && <p role="status">{translate("statusBoard.none")}</p>}
    {visible.map(({ group, threads }) => {
      return <section key={group}><h3>{boardGroupLabel(group)} <span className="muted small">{threads.length}</span></h3>
        {threads.map((t) => {
          const project = state.projects.find((p) => p.id === t.projectId);
          const pc = state.runners.find((r) => r.id === (t.runnerId ?? project?.runnerId)) ?? (!t.runnerId && !project?.runnerId ? state.runners.find((r) => r.online) : undefined);
          const approvals = state.approvals.filter((a) => a.threadId === t.id);
          return <article className="board-row" key={t.id}>
            <button className="board-open" onClick={() => { onSelect(t.id); onOpenChange(false); }}><b>{t.title}</b><span className="muted small">{project?.name} · {pc?.name ?? translate("statusBoard.waiting_for_pc")} · <Ago ts={t.stateSince ?? t.updatedAt} /></span><span className="board-reply">{(group === "failed" && t.failure?.reason) || (group === "decision" && state.decisions.find((d) => d.threadId === t.id && isOpenDecision(d))?.question) || latestReply(state, t.id) || translate("statusBoard.no_reply_yet")}</span></button>
            {approvals.length === 1 && <div className="row-actions"><span className="muted small">{approvals[0]!.summary}</span><button className="btn sm" onClick={() => send({ type: "resolveApproval", id: approvals[0]!.id, decision: "accept" })}>{translate("conversation.allow")}</button><button className="btn sm" onClick={() => send({ type: "resolveApproval", id: approvals[0]!.id, decision: "decline" })}>{translate("conversation.deny")}</button></div>}
            {group === "failed" && t.failure?.input && <div className="row-actions"><button className="btn sm" onClick={() => send({ type: "retryThread", threadId: t.id })}>{translate("conversation.try_again")}</button></div>}
          </article>;
        })}
      </section>;
    })}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
