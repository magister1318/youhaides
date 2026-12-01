import { t as translate } from "./i18n/index.ts";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import * as Dialog from "./Dialog.tsx";
import type { Project, SavedPrompt, UiCommand } from "../../../packages/core/src/types.ts";
import { filterPrompts } from "./workspaceLogic.ts";
import { useNarrow } from "./panes.ts";
import { useBackClose } from "./useBackClose.ts";

export function PromptPicker({ open, onOpenChange, prompts, projectId, onPick }: { open: boolean; onOpenChange: (v: boolean) => void; prompts: SavedPrompt[]; projectId: string; onPick: (body: string) => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const narrow = useNarrow();
  const compact = narrow && filterPrompts(prompts, projectId, "").length > 0;
  const popover = useRef<HTMLElement>(null);
  useBackClose(open && compact, () => onOpenChange(false));
  useEffect(() => {
    if (!open || !compact) return;
    const outside = (e: PointerEvent) => { if (!popover.current?.contains(e.target as Node)) onOpenChange(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, compact, onOpenChange]);
  const list = filterPrompts(prompts, projectId, q);
  const pick = (p?: SavedPrompt) => { if (p) { onPick(p.body); onOpenChange(false); } };
  const contents = <>
    <input autoFocus value={q} placeholder={translate("savedPrompts.search_prompts")} aria-label={translate("savedPrompts.search_prompts")} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={(e) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.max(0, Math.min(list.length - 1, i + 1))); }
      if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
      if (e.key === "Enter") { e.preventDefault(); pick(list[at]); }
    }} />
    <div className="prompt-list">{list.map((p, i) => <button className={`palette-item ${at === i ? "on" : ""}`} key={p.id} onClick={() => pick(p)}><b>{p.title}</b><span className="muted small ellipsis">{p.body.slice(0, 100)}</span></button>)}</div>
    {!list.length && <p className="muted small">{filterPrompts(prompts, projectId, "").length ? translate("savedPrompts.no_matching_prompts") : translate("savedPrompts.save_prompts_in_settings")}</p>}
    <a href="#saved-prompts" onClick={(e) => { e.preventDefault(); onOpenChange(false); window.dispatchEvent(new Event("youhaness:open-prompt-settings")); }}>{translate("savedPrompts.manage_prompts_in_settings")}</a>
  </>;
  if (!open) return null;
  if (compact) return <section ref={popover} role="dialog" aria-label={translate("composer.saved_prompts")} aria-modal="false" className="prompt-picker prompt-popover" onKeyDown={(e) => {
    if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); onOpenChange(false); }
  }}><header><b>{translate("composer.saved_prompts")}</b><button className="icon-btn" aria-label={translate("appSettings.close")} onClick={() => onOpenChange(false)}><X size={16} /></button></header>{contents}</section>;
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={translate("composer.saved_prompts")} className="dialog prompt-picker" aria-describedby={undefined} onCloseAutoFocus={(e) => e.preventDefault()}>{contents}</Dialog.Content></Dialog.Portal></Dialog.Root>;
}

export function SavedPromptsSettings({ prompts, projects, send }: { prompts: SavedPrompt[]; projects: Project[]; send: (cmd: UiCommand) => void }) {
  const [edit, setEdit] = useState<SavedPrompt | null>(null);
  const list = [...prompts].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const move = (i: number, by: number) => { const ids = list.map((p) => p.id); [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!]; send({ type: "reorderPrompts", ids }); };
  return <section id="saved-prompts" tabIndex={-1} className="settings-section saved-prompts"><div className="settings-row"><div className="field-label">{translate("savedPrompts.saved_prompts")}{" "}{list.length} / 200</div><button className="btn sm" disabled={list.length >= 200} onClick={() => setEdit({ id: "", title: "", body: "" })}>{translate("mcp.add")}</button></div>
    {list.map((p, i) => <div className="prompt-row" key={p.id}><div><b>{p.title}</b><div className="muted small">{projects.find((v) => v.id === p.projectId)?.name ?? (p.projectId ? translate("savedPrompts.deleted_project") : translate("savedPrompts.all_projects"))}</div></div><div className="row-actions"><button className="btn sm" onClick={() => setEdit({ ...p })}>{translate("mcp.edit")}</button><button className="btn sm" onClick={() => send({ type: "deletePrompt", id: p.id })}>{translate("mcp.delete")}</button><button className="btn sm" aria-label={translate("savedPrompts.move_up", { title: p.title })} disabled={i === 0} onClick={() => move(i, -1)}>↑</button><button className="btn sm" aria-label={translate("savedPrompts.move_down", { title: p.title })} disabled={i === list.length - 1} onClick={() => move(i, 1)}>↓</button></div></div>)}
    <Dialog.Root open={!!edit} onOpenChange={(v) => { if (!v) setEdit(null); }}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content title={edit?.id ? translate("savedPrompts.edit_prompt") : translate("savedPrompts.add_prompt")} className="dialog" aria-describedby={undefined}>{edit && <form onSubmit={(e) => { e.preventDefault(); send({ type: "savePrompt", ...edit, id: edit.id || undefined }); setEdit(null); }}>
      <label>{translate("savedPrompts.title")}<input autoFocus required maxLength={200} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label><label>{translate("queuedInputs.content")}<textarea required maxLength={20_000} rows={8} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label><label>{translate("savedPrompts.project")}<select value={edit.projectId ?? ""} onChange={(e) => setEdit({ ...edit, projectId: e.target.value || undefined })}><option value="">{translate("savedPrompts.all_projects")}</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label><div className="dialog-actions"><button className="btn primary" disabled={!edit.title.trim() || !edit.body.trim()}>{translate("mcp.save")}</button></div>
    </form>}</Dialog.Content></Dialog.Portal></Dialog.Root>
  </section>;
}
