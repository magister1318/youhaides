import { t as translate } from "./i18n/index.ts";
import { useEffect, useState } from "react";
import * as Dialog from "./Dialog.tsx";
import type { Snapshot, UiCommand } from "../../../packages/core/src/types.ts";
import { boardGroups, boardGroup, latestReply } from "./workspaceLogic.ts";
import { Ago } from "./ui.tsx";

export function StatusBoard({ open, onOpenChange, state, send, onSelect }: { open: boolean; onOpenChange: (v: boolean) => void; state: Snapshot; send: (cmd: UiCommand) => void; onSelect: (id: string) => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!open) return; setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(timer); }, [open]);
  if (!open) return null;
  const groups = boardGroups().map((group) => ({ group, threads: state.threads.filter((t) => boardGroup(state, t, now) === group).sort((a, b) => (b.stateSince ?? b.updatedAt) - (a.stateSince ?? a.updatedAt)) }));
  const empty = groups.filter(({ threads }) => !threads.length);
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={translate("commandPalette.status_board")} className="dialog wide status-board" aria-describedby={undefined}>
    {empty.length > 0 && <p className="board-empty-summary muted small">{empty.map(({ group }) => `${group} 0`).join(" · ")}</p>}
    {groups.map(({ group, threads }) => {
      return <section className={threads.length ? undefined : "board-empty-group"} key={group}><h3>{group} <span className="muted small">{threads.length}</span></h3>
        {!threads.length && <p className="muted small">{translate("statusBoard.none")}</p>}
        {threads.map((t) => {
          const project = state.projects.find((p) => p.id === t.projectId);
          const pc = state.runners.find((r) => r.id === (t.runnerId ?? project?.runnerId)) ?? (!t.runnerId && !project?.runnerId ? state.runners.find((r) => r.online) : undefined);
          const approvals = state.approvals.filter((a) => a.threadId === t.id);
          return <article className="board-row" key={t.id}>
            <button className="board-open" onClick={() => { onSelect(t.id); onOpenChange(false); }}><b>{t.title}</b><span className="muted small">{project?.name} · {pc?.name ?? translate("statusBoard.waiting_for_pc")} · <Ago ts={t.stateSince ?? t.updatedAt} /></span><span className="board-reply">{latestReply(state, t.id) || translate("statusBoard.no_reply_yet")}</span></button>
            {approvals.length === 1 && <div className="row-actions"><span className="muted small">{approvals[0]!.summary}</span><button className="btn sm" onClick={() => send({ type: "resolveApproval", id: approvals[0]!.id, decision: "accept" })}>{translate("statusBoard.approval")}</button><button className="btn sm" onClick={() => send({ type: "resolveApproval", id: approvals[0]!.id, decision: "decline" })}>{translate("conversation.deny")}</button></div>}
          </article>;
        })}
      </section>;
    })}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
