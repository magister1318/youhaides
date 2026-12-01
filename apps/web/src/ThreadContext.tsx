import { t as translate } from "./i18n/index.ts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as Dialog from "./Dialog.tsx";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import type { Thread, UiCommand } from "../../../packages/core/src/types.ts";

/** Context menu, keyboard menu key, and a stationary touch hold share the same actions. */
export function ThreadContext({ thread, send, children }: { thread: Thread; send: (cmd: UiCommand) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const held = useRef(false);
  const start = useRef({ x: 0, y: 0 });
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  const actions = [
    { label: thread.pinnedAt ? translate("threadContext.unpin") : translate("threadContext.pin"), run: () => send({ type: "pinThread", threadId: thread.id, pinned: !thread.pinnedAt }) },
    { label: thread.archived ? translate("threadContext.reopen") : translate("threadContext.archive"), run: () => send({ type: "archiveThread", threadId: thread.id, archived: !thread.archived }) },
  ];
  return <div className="thread-list-row" onContextMenu={(e) => { e.preventDefault(); cancel(); setOpen(true); }} onKeyDown={(e) => { if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); setOpen(true); } }} onPointerDown={(e) => {
    if (e.pointerType !== "touch" || !(e.target as HTMLElement).closest(".list-thread")) return;
    held.current = false; start.current = { x: e.clientX, y: e.clientY }; cancel();
    timer.current = setTimeout(() => { held.current = true; setOpen(true); }, 500);
  }} onPointerMove={(e) => { if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel(); }} onPointerUp={cancel} onPointerCancel={cancel} onClickCapture={(e) => { if (held.current) { held.current = false; e.preventDefault(); e.stopPropagation(); } }}>
    {children}
    <Dropdown.Root><Dropdown.Trigger asChild><button className="icon-btn thread-context-button" aria-label={translate("threadContext.more_actions_for", { title: thread.title })}><MoreHorizontal size={16} /></button></Dropdown.Trigger><Dropdown.Portal><Dropdown.Content className="menu" align="end">{actions.map((a) => <Dropdown.Item className="menu-item" key={a.label} onSelect={a.run}>{a.label}</Dropdown.Item>)}</Dropdown.Content></Dropdown.Portal></Dropdown.Root>
    <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={thread.title} className="dialog" aria-describedby={undefined}><div className="context-actions">{actions.map((a) => <button className="btn" key={a.label} onClick={() => { a.run(); setOpen(false); }}>{a.label}</button>)}</div></Dialog.Content></Dialog.Portal></Dialog.Root>
  </div>;
}
